/* Movies the browser cannot play, or should get smaller: FFmpeg converts them while they are watched.
 *
 *   media.info {path}                 -> ack {duration, width, height, video, audio, deep}
 *   media.play {path, start, height}  -> ack, then a fragmented MP4 (H.264, AAC) from that second on, as
 *                                        [request id][bytes] on "files". height 0 = as it is.
 *   media.more {id, bytes}               the client allows this many bytes more. Without them FFmpeg waits,
 *                                        so a paused movie costs nothing.
 *   media.stop {id}
 *   media.end {id, bytes}                everything is on its way, this many bytes;  fs.failed {id, msg} */
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include "conf.h"
#include "jobs.h"
#include "msg.h"
#include "nas.h"
#include "rd.h"
#include "session.h"

#define PIECE 16384
#define MAX_CREDIT (32.0 * 1024 * 1024)

typedef struct media {
    session_t *s;          /* NULL: stopped while the file was being opened */
    space_t *space;
    long id;
    char path[3100];
    double start, credit, total;
    int height, opening, err;
    int in, out;           /* the movie; the pipe from FFmpeg */
    pid_t pid;             /* 0 once it is being waited for */
    ev_io rio;
    uint8_t buf[65536];
    size_t have, sent;
    struct media *next;
} media_t;

static int running;

static const char *ffmpeg(void) { return rd_conf_get(N.conf, "media", "ffmpeg", "ffmpeg"); }

/* ---------------- the end of a process ---------------- */

typedef struct {
    pid_t pid;
    int status;
    unsigned serial; /* 0: nobody wants to know */
    long id;
} reap_t;

static void media_stop(media_t *m);

static media_t *find(session_t *s, long id)
{
    for (media_t *m = s ? s->media : NULL; m; m = m->next)
        if (m->id == id)
            return m;
    return NULL;
}

static void failed(session_t *s, long id, const char *msg)
{
    cJSON *j = msg_new("fs.failed", 0, NULL);
    cJSON_AddNumberToObject(msg_d(j), "id", (double)id);
    cJSON_AddStringToObject(msg_d(j), "msg", msg);
    session_ctrl(s, j);
}

static void reap_work(void *arg)
{
    reap_t *r = arg;
    int st = 0;
    while (waitpid(r->pid, &st, 0) < 0 && errno == EINTR)
        ;
    r->status = WIFEXITED(st) ? WEXITSTATUS(st) : -1;
}

static void reap_done(void *arg)
{
    reap_t *r = arg;
    session_t *s = r->serial ? session_by_serial(r->serial) : NULL;
    media_t *m = find(s, r->id);
    if (m) {
        if (r->status == 0) {
            cJSON *j = msg_new("media.end", 0, NULL);
            cJSON_AddNumberToObject(msg_d(j), "id", (double)m->id);
            cJSON_AddNumberToObject(msg_d(j), "bytes", m->total);
            session_ctrl(s, j);
        } else {
            LOGW("converting %s ended with status %d", m->path, r->status);
            failed(s, m->id, r->status == 127 ? "FFmpeg is not installed on the NAS." : "The NAS could not convert this movie.");
        }
        media_stop(m);
    }
    free(r);
}

static void reap(media_t *m, int tell)
{
    reap_t *r = calloc(1, sizeof *r);
    r->pid = m->pid;
    r->serial = tell ? m->s->serial : 0;
    r->id = m->id;
    m->pid = 0;
    running--;
    job_run(Q_READ, reap_work, reap_done, r);
}

static void media_stop(media_t *m)
{
    for (media_t **pp = &m->s->media; *pp; pp = &(*pp)->next)
        if (*pp == m) {
            *pp = m->next;
            break;
        }
    m->s = NULL;
    if (m->opening) /* freed when that ends */
        return;
    ev_io_stop(N.loop, &m->rio);
    if (m->pid) {
        kill(-m->pid, SIGKILL);
        kill(m->pid, SIGKILL);
        reap(m, 0);
    }
    if (m->in >= 0)
        close(m->in);
    if (m->out >= 0)
        close(m->out);
    free(m);
}

/* ---------------- FFmpeg to the client ---------------- */

static void arm(media_t *m)
{
    if (m->out >= 0 && m->sent == m->have && m->credit > 0)
        ev_io_start(N.loop, &m->rio);
}

static void on_out(struct ev_loop *loop, ev_io *w, int revents)
{
    media_t *m = w->data;
    ssize_t n = read(m->out, m->buf, (size_t)RD_MIN(m->credit, (double)sizeof m->buf));
    if (n < 0 && (errno == EAGAIN || errno == EINTR))
        return;
    ev_io_stop(loop, w);
    if (n <= 0) {
        close(m->out);
        m->out = -1;
        reap(m, 1);
        return;
    }
    m->have = (size_t)n;
    m->sent = 0;
    m->credit -= (double)n;
    m->total += (double)n;
    session_pump(m->s);
}

int media_pump(session_t *s)
{
    uint8_t msg[PIECE];
    for (media_t *m = s->media; m; m = m->next) {
        if (m->sent == m->have)
            continue;
        size_t n = RD_MIN(m->have - m->sent, sizeof msg - 4);
        rd_put_be32(msg, (uint32_t)m->id);
        memcpy(msg + 4, m->buf + m->sent, n);
        if (peer_send(s->peer, "files", 1, msg, n + 4) < 0)
            return 0;
        m->sent += n;
        arm(m);
        return 1;
    }
    return 0;
}

static void play(media_t *m)
{
    static const struct { int height; const char *rate, *buf; } RATES[] = {
        { 360, "1000k", "2000k" }, { 480, "1800k", "3600k" }, { 720, "4000k", "8000k" }, { 1080, "8000k", "16000k" }, { 1 << 30, "24000k", "48000k" } };
    char ss[40], vf[200];
    int p[2], k = 0, h = m->height ? m->height : 4320;
    while (h > RATES[k].height)
        k++;
    snprintf(ss, sizeof ss, "%.3f", m->start);
    /* the short side gets this size, so that upright phone videos keep their shape */
    snprintf(vf, sizeof vf, "scale=w='if(gt(iw,ih),-2,trunc(min(%d,iw)/2)*2)':h='if(gt(iw,ih),trunc(min(%d,ih)/2)*2,-2)'", h, h);
    /* See make_preview about the whitelist. */
    char *argv[] = { (char *)ffmpeg(), "-v", "error", "-nostdin", "-ss", ss, "-protocol_whitelist", "file", "-i", "file:/proc/self/fd/3",
                     "-map", "0:V:0", "-map", "0:a:0?", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1", "-vf", vf,
                     "-c:v", "libx264", "-preset", (char *)rd_conf_get(N.conf, "media", "preset", "veryfast"), "-profile:v", "high", "-pix_fmt", "yuv420p",
                     "-crf", "23", "-maxrate", (char *)RATES[k].rate, "-bufsize", (char *)RATES[k].buf,
                     "-force_key_frames", "expr:gte(t,n_forced*2)", "-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "160k",
                     "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1", NULL };
    if (pipe2(p, O_CLOEXEC) < 0) {
        failed(m->s, m->id, strerror(errno));
        media_stop(m);
        return;
    }
    fcntl(p[0], F_SETFL, O_NONBLOCK);
    m->pid = job_spawn(argv, m->in, -1, p[1], -1);
    close(p[1]);
    close(m->in);
    m->in = -1;
    m->out = p[0];
    if (m->pid < 0) {
        m->pid = 0;
        failed(m->s, m->id, "The NAS cannot start another program.");
        media_stop(m);
        return;
    }
    running++;
    ev_io_init(&m->rio, on_out, m->out, EV_READ);
    m->rio.data = m;
    arm(m);
}

static void open_work(void *arg)
{
    media_t *m = arg;
    struct stat st;
    m->in = space_open(m->space, m->path, O_RDONLY | O_NONBLOCK, 0);
    if (m->in < 0 || fstat(m->in, &st) < 0 || !S_ISREG(st.st_mode))
        m->err = 1;
}

static void open_done(void *arg)
{
    media_t *m = arg;
    m->opening = 0;
    if (!m->s) {
        if (m->in >= 0)
            close(m->in);
        free(m);
    } else if (m->err || running >= rd_conf_int(N.conf, "media", "max", 3)) {
        session_error(m->s, m->id, m->err ? "failed" : "busy", m->err ? "The movie cannot be opened." : "The NAS is converting other movies already. Try again later, or choose Original.");
        media_stop(m);
    } else {
        session_ctrl(m->s, msg_ack(m->id, NULL));
        play(m);
    }
}

/* ---------------- what is in a file ---------------- */

typedef struct {
    unsigned serial;
    long id;
    space_t *space;
    char path[3100];
    const char *err;
    double duration;
    int w, h, deep;
    char video[24], audio[24];
} info_t;

static void parse_line(info_t *f, char *l)
{
    int hh, mm;
    double ss;
    char *p;
    l += strspn(l, " ");
    if (sscanf(l, "Duration: %d:%d:%lf", &hh, &mm, &ss) == 3) {
        f->duration = hh * 3600.0 + mm * 60.0 + ss;
    } else if (strncmp(l, "Stream #", 8)) {
        return;
    } else if ((p = strstr(l, ": Video: ")) && !f->video[0] && !strstr(l, "(attached pic)")) {
        sscanf(p + 9, "%23[a-z0-9_]", f->video);
        f->deep = strstr(p, "10le") || strstr(p, "12le") || strstr(p, "422p") || strstr(p, "444p");
        while (!f->h && (p = strstr(p, ", "))) {
            p += 2;
            if (sscanf(p, "%5dx%5d", &f->w, &f->h) != 2 || f->w <= 0 || f->h <= 0)
                f->w = f->h = 0;
        }
    } else if ((p = strstr(l, ": Audio: ")) && !f->audio[0]) {
        sscanf(p + 9, "%23[a-z0-9_]", f->audio);
    }
}

static void info_work(void *arg)
{
    info_t *f = arg;
    int fd = space_open(f->space, f->path, O_RDONLY | O_NONBLOCK, 0), log = memfd_create("info", MFD_CLOEXEC);
    struct stat st;
    if (fd < 0 || log < 0 || fstat(fd, &st) < 0 || !S_ISREG(st.st_mode)) {
        f->err = "The movie cannot be opened.";
    } else {
        char *argv[] = { (char *)ffmpeg(), "-hide_banner", "-nostdin", "-protocol_whitelist", "file", "-i", "file:/proc/self/fd/3", NULL };
        int r = job_exec_log(argv, fd, -1, 30, log); /* always "fails": it is told no output */
        char *text = calloc(1, 65536), *save = NULL;
        if (pread(log, text, 65535, 0) > 0)
            for (char *l = strtok_r(text, "\n", &save); l; l = strtok_r(NULL, "\n", &save))
                parse_line(f, l);
        free(text);
        if (r == 127)
            f->err = "FFmpeg is not installed on the NAS.";
        else if (!f->video[0] || f->duration <= 0)
            f->err = "This is not a movie the NAS can read.";
    }
    if (fd >= 0)
        close(fd);
    if (log >= 0)
        close(log);
}

static void info_done(void *arg)
{
    info_t *f = arg;
    session_t *s = session_by_serial(f->serial);
    if (s && f->err) {
        session_error(s, f->id, "failed", f->err);
    } else if (s) {
        cJSON *d = cJSON_CreateObject();
        cJSON_AddNumberToObject(d, "duration", f->duration);
        cJSON_AddNumberToObject(d, "width", f->w);
        cJSON_AddNumberToObject(d, "height", f->h);
        cJSON_AddStringToObject(d, "video", f->video);
        cJSON_AddStringToObject(d, "audio", f->audio);
        cJSON_AddBoolToObject(d, "deep", f->deep);
        session_ctrl(s, msg_ack(f->id, d));
    }
    free(f);
}

/* ---------------- requests ---------------- */

int media_request(session_t *s, const char *t, long id, cJSON *d)
{
    if (strncmp(t, "media.", 6))
        return 0;
    if (id <= 0 || id > 0xFFFFFFFFL) {
        session_error(s, 0, "bad_request", "a media request needs an id");
        return 1;
    }
    if (!strcmp(t, "media.more") || !strcmp(t, "media.stop")) {
        media_t *m = find(s, (long)msg_num(d, "id", 0));
        if (m && t[6] == 's') {
            media_stop(m);
        } else if (m) {
            double b = msg_num(d, "bytes", 0);
            if (b > 0)
                m->credit = RD_MIN(m->credit + (double)(int64_t)RD_MIN(b, MAX_CREDIT), MAX_CREDIT);
            if (!m->opening)
                arm(m);
        }
        session_ctrl(s, msg_ack(id, NULL));
        return 1;
    }
    const char *path = msg_str(d, "path", NULL);
    if (!space_path_ok(path) || !path[1]) {
        session_error(s, id, "bad_request", "This name cannot be used.");
        return 1;
    }
    if (!files_space(s, id))
        return 1;
    if (!strcmp(t, "media.info")) {
        info_t *f = calloc(1, sizeof *f);
        f->serial = s->serial;
        f->id = id;
        f->space = s->space;
        snprintf(f->path, sizeof f->path, "%s", path);
        job_run(Q_SLOW, info_work, info_done, f);
    } else if (!strcmp(t, "media.play")) {
        double start = msg_num(d, "start", 0), h = msg_num(d, "height", 0);
        int n = 0;
        for (media_t *m = s->media; m; m = m->next)
            n++;
        if (n >= 4 || find(s, id)) {
            session_error(s, id, "busy", "Too many movies at once.");
            return 1;
        }
        media_t *m = calloc(1, sizeof *m);
        m->s = s;
        m->space = s->space;
        m->id = id;
        m->in = m->out = -1;
        m->start = start > 0 && start < 1e6 ? start : 0;
        m->height = h >= 144 && h <= 4320 ? (int)h : 0;
        m->opening = 1;
        snprintf(m->path, sizeof m->path, "%s", path);
        m->next = s->media;
        s->media = m;
        job_run(Q_READ, open_work, open_done, m);
    } else {
        session_error(s, id, "unsupported", t);
    }
    return 1;
}

void media_drop(session_t *s)
{
    while (s->media)
        media_stop(s->media);
}
