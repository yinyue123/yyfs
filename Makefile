# yyfs backend. The web client is built separately (package.json).
#
#   make          hub, NAS daemon and command line client, in build/
#                 and the Linux app (build/yyfs) if libfuse3-dev is installed
#                 on a Mac: the command line client and build/yyfs.app
#   make test     build and run the backend tests
#   make IOS=iphoneos build/iphoneos/libphone.a   on a Mac: what the iPhone app is linked with
#   make SAN=1    the same with the address and undefined behaviour sanitizers, in build/san/
#
# Third-party libraries are compiled from third_party/ and linked in.

CC    ?= cc
OPT   := -O2 -g
B     := build
ifeq ($(SAN),1)
B     := build/san
OPT   := -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer
endif

ifeq ($(shell uname),Darwin)
MAC := 1
# kqueue has trouble with some kinds of descriptors; poll is enough for a client
EV_DEFS := -DEV_STANDALONE=1 -DEV_USE_POLL=1 -DEV_USE_SELECT=1 -DEV_USE_KQUEUE=0 -DEV_USE_EPOLL=0 -DEV_USE_EVENTFD=0 -DEV_USE_MONOTONIC=1 \
           -DEV_USE_REALTIME=0 -DEV_USE_NANOSLEEP=1 -DEV_USE_4HEAP=1 -DEV_COMPAT3=0 -DEV_CHILD_ENABLE=0
OS_DEFS := -D_DARWIN_C_SOURCE $(if $(IOS),-DRD_IOS,-DRD_DESKTOP) -DHAVE_SA_LEN -DHAVE_SIN_LEN -DHAVE_SIN6_LEN -DHAVE_SCONN_LEN -D__APPLE_USE_RFC_2292
ifdef IOS # iphoneos or iphonesimulator: only the library, for ios/yyfs.xcodeproj
B := build/$(IOS)
unexport MACOSX_DEPLOYMENT_TARGET
override CC := xcrun -sdk $(IOS) clang -target arm64-apple-ios17.0$(if $(filter iphonesimulator,$(IOS)),-simulator) -Iios/compat
else
export MACOSX_DEPLOYMENT_TARGET := 13.0
endif
OPT += $(if $(UNIVERSAL),-arch arm64 -arch x86_64)
LIBTOOL := libtool -static -no_warning_for_no_symbols -o
else
EV_DEFS := -DEV_STANDALONE=1 -DEV_USE_EPOLL=1 -DEV_USE_POLL=1 -DEV_USE_SELECT=1 -DEV_USE_LINUXAIO=0 -DEV_USE_IOURING=0 \
           -DEV_USE_INOTIFY=0 -DEV_USE_EVENTFD=1 -DEV_USE_SIGNALFD=0 -DEV_USE_TIMERFD=0 -DEV_USE_MONOTONIC=1 \
           -DEV_USE_REALTIME=0 -DEV_USE_NANOSLEEP=1 -DEV_USE_4HEAP=1 -DEV_COMPAT3=0 -DEV_CHILD_ENABLE=0
OS_DEFS := -D_GNU_SOURCE
LIBTOOL := ar rcs
endif
DEFS    := $(OS_DEFS) $(EV_DEFS) -DMBEDTLS_CONFIG_FILE='"rd_mbedtls_config.h"' \
           -DINI_ALLOW_INLINE_COMMENTS=1 -DINI_STOP_ON_FIRST_ERROR=1 -DINI_MAX_LINE=1024
INCS    := -Icommon -Irtc -Ilibyyfs -Ithird_party/libev -Ithird_party/inih -Ithird_party/cjson -Ithird_party/picohttpparser \
           -Ithird_party/crypt_blowfish -Ithird_party/mbedtls/include -Ithird_party/usrsctp/usrsctplib
CFLAGS  += $(OPT) -std=gnu11 -fno-strict-aliasing -ffunction-sections -fdata-sections $(INCS) $(DEFS)
WARN    := -Wall -Wextra -Wno-unused-parameter -Wshadow -Wformat=2 -Wno-format-truncation
ifdef MAC
LDFLAGS += -Wl,-dead_strip
LIBS    := -framework Security -framework CoreFoundation
WARN    += -Wno-gnu-folding-constant
else
LDFLAGS += -Wl,--gc-sections
LIBS    := -lm -lpthread -lutil
endif
SCTP_DEFS := -D__Userspace__ -DSCTP_SIMPLE_ALLOCATOR -DSCTP_PROCESS_LEVEL_LOCKS -DHAVE_SYS_QUEUE_H -DHAVE_STDATOMIC_H

TP_SRC := third_party/libev/ev.c third_party/inih/ini.c third_party/cjson/cJSON.c third_party/picohttpparser/picohttpparser.c \
          third_party/crypt_blowfish/crypt_blowfish.c $(wildcard third_party/mbedtls/library/*.c) \
          $(wildcard third_party/usrsctp/usrsctplib/*.c third_party/usrsctp/usrsctplib/netinet/*.c third_party/usrsctp/usrsctplib/netinet6/*.c)
obj     = $(1:%.c=$(B)/obj/%.o)
COMMON := $(wildcard common/*.c)
RTC    := $(wildcard rtc/*.c)
HUB    := $(wildcard hub/*.c)
NAS    := $(wildcard nas/*.c)
CLI    := $(wildcard cli/*.c)
LIB    := $(wildcard libyyfs/*.c)
LINUX  := $(wildcard linux/*.c)
FUSE_C := $(shell pkg-config --cflags fuse3 2>/dev/null)
FUSE_L := $(shell pkg-config --libs fuse3 2>/dev/null)
ifeq ($(STATIC_FUSE),1) # for packages: the library has another name on each system
FUSE_L := -Wl,-Bstatic -lfuse3 -Wl,-Bdynamic -lpthread -ldl
endif

ifdef MAC
all: $(B)/yyfs-cli app
else
all: $(B)/yyfs-hub $(B)/yyfsd $(B)/yyfs-cli
ifneq ($(FUSE_L),)
all: $(B)/yyfs
endif
endif

$(B)/libthird.a: $(call obj,$(TP_SRC))
	rm -f $@; $(LIBTOOL) $@ $^
$(B)/librtc.a: $(call obj,$(COMMON) $(RTC))
	rm -f $@; $(LIBTOOL) $@ $^

$(B)/obj/third_party/usrsctp/%.o: third_party/usrsctp/%.c Makefile
	@mkdir -p $(@D)
	$(CC) $(CFLAGS) $(SCTP_DEFS) -w -c $< -o $@
$(B)/obj/third_party/%.o: third_party/%.c common/rd_mbedtls_config.h Makefile
	@mkdir -p $(@D)
	$(CC) $(CFLAGS) -w -c $< -o $@
$(B)/obj/%.o: %.c Makefile
	@mkdir -p $(@D)
	$(CC) $(CFLAGS) $(WARN) -MMD -MP -c $< -o $@

$(B)/yyfs-hub: $(call obj,$(HUB)) $(B)/librtc.a $(B)/libthird.a
	$(CC) $(OPT) $(LDFLAGS) -o $@ $^ $(LIBS)
$(B)/yyfsd: $(call obj,$(NAS)) $(B)/librtc.a $(B)/libthird.a
	$(CC) $(OPT) $(LDFLAGS) -o $@ $^ $(LIBS)
$(B)/libyyfs.a: $(call obj,$(LIB))
	rm -f $@; $(LIBTOOL) $@ $^
$(B)/obj/linux/%.o: linux/%.c Makefile
	@mkdir -p $(@D)
	$(CC) $(CFLAGS) $(FUSE_C) $(WARN) -MMD -MP -c $< -o $@
ifndef MAC
$(B)/yyfs: $(call obj,$(LINUX)) $(B)/libyyfs.a $(B)/librtc.a $(B)/libthird.a
	$(CC) $(OPT) $(LDFLAGS) -o $@ $^ $(FUSE_L) $(LIBS)
endif
$(B)/yyfs-cli: $(call obj,$(CLI)) $(B)/libyyfs.a $(B)/librtc.a $(B)/libthird.a
	$(CC) $(OPT) $(LDFLAGS) -o $@ $^ $(LIBS)

$(B)/phone: $(call obj,tests/phone.c ios/phone.c) $(B)/libyyfs.a $(B)/librtc.a $(B)/libthird.a
	$(CC) $(OPT) $(LDFLAGS) -o $@ $^ $(LIBS)
$(B)/keep: $(B)/obj/tests/keep.o $(B)/libyyfs.a $(B)/librtc.a $(B)/libthird.a
	$(CC) $(OPT) $(LDFLAGS) -o $@ $^ $(LIBS)

ifdef MAC
include mac/mac.mk
endif
$(B)/libphone.a: $(call obj,ios/phone.c mac/engine.c $(LIB) $(COMMON) $(RTC) $(TP_SRC))
	rm -f $@; $(LIBTOOL) $@ $^

test: all $(B)/keep $(B)/phone
	$(B)/keep
	node tests/backend.mjs $(B)

clean:
	rm -rf build

-include $(patsubst %.o,%.d,$(call obj,$(COMMON) $(RTC) $(HUB) $(NAS) $(CLI) $(LIB) $(LINUX) ios/phone.c))
.PHONY: all test clean
