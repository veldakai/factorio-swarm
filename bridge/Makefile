# Builds the in-process bridge library for the macOS Factorio client.
# make: the library every client loads. make exp: the same source to runtime/bridge-exp/, for
# trying a change in one client of your own (start it with that library) before deploying.
OUT := ../runtime/bridge/libfswarm-bridge.dylib
EXP := ../runtime/bridge-exp/libfswarm-bridge.dylib
CFLAGS := -dynamiclib -fobjc-arc -O2 -Wall -arch arm64 \
  -framework Cocoa -framework Metal -framework QuartzCore -framework IOSurface -framework ImageIO

$(OUT): bridge.m
	mkdir -p $(dir $(OUT))
	clang $(CFLAGS) -o $@ $<

exp: bridge.m
	mkdir -p $(dir $(EXP))
	clang $(CFLAGS) -o $(EXP) $<
	./symbols.sh ../runtime/factorio.app $(dir $(EXP))

clean:
	rm -f $(OUT) $(EXP)
.PHONY: clean exp
