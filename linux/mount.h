#ifndef YY_MOUNT_H
#define YY_MOUNT_H

/* Shows the files at dir until it is unmounted or mount_end is called. An exit code. */
int  mount_run(const char *dir);
void mount_end(void); /* from any thread or a signal */

#endif
