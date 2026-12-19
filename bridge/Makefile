# Builds the in-process bridge library for the macOS Factorio client.
OUT := ../runtime/bridge/libfswarm-bridge.dylib

$(OUT): bridge.m
	mkdir -p $(dir $(OUT))
	clang -dynamiclib -fobjc-arc -O2 -Wall -arch arm64 \
	  -framework Cocoa -framework Metal -framework QuartzCore -framework IOSurface -framework ImageIO \
	  -o $@ $<

clean:
	rm -f $(OUT)
.PHONY: clean
