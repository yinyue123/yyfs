# The Mac app, included by the Makefile on a Mac.
#
#   make app                                       build/yyfs.app, signed for this computer only
#   make app TEAM=ABCDE12345 SIGN="Developer ID Application: ..."    signed for others
#   make build/drive                               the extension as a test program, see tests/mac.mjs

VERSION ?= 0.1.1
SIGN  ?= -
TEAM  ?=
GROUP := $(if $(TEAM),$(TEAM).app.yyfs,group.app.yyfs)
APP   := $(B)/yyfs.app
APPEX := $(APP)/Contents/PlugIns/yyfsFiles.appex
# UNIVERSAL=1: for Apple silicon and Intel
ARCHS := $(if $(UNIVERSAL),arm64 x86_64,$(shell uname -m))
SWIFTFLAGS := $(if $(SAN),-Onone -sanitize=address,-O) -g -swift-version 5 \
              -import-objc-header mac/Bridge.h $(INCS) -Imac -Xlinker -dead_strip
MACLIBS := $(B)/obj/mac/engine.o $(B)/libyyfs.a $(B)/librtc.a $(B)/libthird.a $(LIBS) -framework FileProvider
FILES := mac/Shared.swift mac/Item.swift mac/Enumerator.swift mac/Extension.swift
CDEPS := $(B)/obj/mac/engine.o $(B)/libyyfs.a $(B)/librtc.a $(B)/libthird.a mac/Bridge.h mac/engine.h libyyfs/store.h
FILL  = sed -e 's/@VERSION@/$(VERSION)/g' -e 's/@GROUP@/$(GROUP)/g'
# $(call swift,flags and sources): one program for each kind of processor, then together
swift = set -e; for a in $(ARCHS); do swiftc $(SWIFTFLAGS) -target $$a-apple-macos$(MACOSX_DEPLOYMENT_TARGET) -o $@-$$a $(1); done; \
        lipo -create -output $@ $(ARCHS:%=$@-%); rm -rf $(ARCHS:%=$@-%) $(ARCHS:%=$@-%.dSYM)
STAMP = $(if $(filter -,$(SIGN)),,--options runtime --timestamp)

$(B)/yyfsFiles: $(FILES) $(CDEPS) mac/mac.mk
	$(call swift,-module-name yyfsFiles -parse-as-library -application-extension $(FILES) $(MACLIBS) -Xlinker -e -Xlinker _NSExtensionMain)
$(B)/yyfs: mac/main.swift mac/App.swift mac/Domain.swift mac/Shared.swift $(CDEPS) mac/mac.mk
	$(call swift,-module-name yyfs mac/main.swift mac/App.swift mac/Domain.swift mac/Shared.swift $(MACLIBS))
$(B)/drive: tests/drive/main.swift $(FILES) $(CDEPS) mac/mac.mk
	$(call swift,-module-name drive tests/drive/main.swift $(FILES) $(MACLIBS))

$(APP): $(B)/yyfs $(B)/yyfsFiles $(wildcard mac/*.plist mac/*.entitlements)
	rm -rf $@; mkdir -p $@/Contents/MacOS $@/Contents/Resources $(APPEX)/Contents/MacOS
	cp LICENSE $@/Contents/Resources/LICENSE.txt; packaging/notices.sh > $@/Contents/Resources/third-party-licenses.txt
	$(FILL) mac/App.plist > $@/Contents/Info.plist
	$(FILL) mac/Extension.plist > $(APPEX)/Contents/Info.plist
	$(FILL) mac/App.entitlements > $(B)/app.entitlements
	$(FILL) mac/Extension.entitlements > $(B)/extension.entitlements
	cp $(B)/yyfs $@/Contents/MacOS/; cp $(B)/yyfsFiles $(APPEX)/Contents/MacOS/
	codesign --force --sign "$(SIGN)" $(STAMP) --entitlements $(B)/extension.entitlements $(APPEX)
	codesign --force --sign "$(SIGN)" $(STAMP) --entitlements $(B)/app.entitlements $@
app: $(APP)
.PHONY: app
