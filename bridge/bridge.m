// factorio-swarm bridge: an in-process input/capture agent for the Factorio client.
//
// Loaded with DYLD_INSERT_LIBRARIES into the standalone (non-Steam) macOS client.
// It gives a controller process three things, all scoped to this one game process:
//   1. input  - keyboard/mouse events fed into the game's own SDL3 input layer
//               (no CGEvent, no global cursor, no focus: the human's desktop is untouched)
//   2. frames - screenshots read from the game's own Metal drawables
//   3. window - the window never activates, never takes key focus, ignores the real
//               mouse and keeps rendering while occluded or on another Space
//
// Protocol: newline-delimited JSON over a Unix socket ($FSWARM_SOCK). See docs/bridge.md.

#import <Cocoa/Cocoa.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#import <IOSurface/IOSurface.h>
#import <ImageIO/ImageIO.h>
#import <objc/runtime.h>
#include <dlfcn.h>
#include <mach-o/dyld.h>
#include <mach-o/loader.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/stat.h>
#include <pthread.h>
#include <poll.h>
#include <stdatomic.h>
#include <mach/mach.h>

// ---------- logging ----------
static FILE *gLog;
static void blog(NSString *fmt, ...) {
  va_list ap; va_start(ap, fmt);
  NSString *s = [[NSString alloc] initWithFormat:fmt arguments:ap];
  va_end(ap);
  FILE *f = gLog ? gLog : stderr;
  fprintf(f, "[bridge %.3f] %s\n", CFAbsoluteTimeGetCurrent(), s.UTF8String);
  fflush(f);
}

// ---------- SDL3 (statically linked into the game; symbols are exported) ----------
typedef struct SDL_Window SDL_Window;
static struct {
  bool (*SendKeyboardKey)(uint64_t ts, uint32_t kbd, int raw, int scancode, bool down);
  bool (*SendKeyboardText)(const char *text);
  bool (*SetKeyboardFocus)(SDL_Window *w);
  bool (*SetMouseFocus)(SDL_Window *w);
  void (*SendMouseMotion)(uint64_t ts, SDL_Window *w, uint32_t mouse, bool rel, float x, float y);
  void (*SendMouseButton)(uint64_t ts, SDL_Window *w, uint32_t mouse, uint8_t button, bool down);
  void (*SendMouseWheel)(uint64_t ts, SDL_Window *w, uint32_t mouse, float x, float y, int dir);
  SDL_Window **(*GetWindows)(int *count);
  void (*free_)(void *p);
  int (*GetVersion)(void);
  int (*GetScancodeFromName)(const char *name);
  bool (*GetWindowSize)(SDL_Window *w, int *x, int *y);
  bool (*GetWindowSizeInPixels)(SDL_Window *w, int *x, int *y);
  uint64_t (*GetWindowFlags)(SDL_Window *w);
  uint32_t (*GetMouseState)(float *x, float *y);
  SDL_Window *(*GetKeyboardFocus)(void);
  SDL_Window *(*GetMouseFocus)(void);
  bool (*TextInputActive)(SDL_Window *w);
  bool (*AddEventWatch)(bool (*fn)(void *, void *), void *userdata);
} S;
static NSMutableArray<NSString *> *gMissing;

// The address of a function or variable of the game. From 2.1.26 on the game no longer exports most of its names, so what dlsym
// does not know is read from a table made from the game's own debug file (bridge/symbols.sh): BUILD-UUID.sym beside this library,
// lines "name hexaddress". The build id in the file name ties the table to exactly this binary; without a match nothing resolves.
static NSDictionary<NSString *, NSNumber *> *gTable;
static uintptr_t gSlide;
static void loadTable(void) {
  gTable = @{};
  for (uint32_t i = 0; i < _dyld_image_count(); i++) {
    const struct mach_header_64 *h = (const struct mach_header_64 *)_dyld_get_image_header(i);
    if (!h || h->filetype != MH_EXECUTE) continue;
    gSlide = (uintptr_t)_dyld_get_image_vmaddr_slide(i);
    const struct load_command *lc = (const void *)(h + 1);
    for (uint32_t k = 0; k < h->ncmds; k++, lc = (const void *)((const char *)lc + lc->cmdsize)) {
      if (lc->cmd != LC_UUID) continue;
      Dl_info me;
      if (!dladdr((void *)loadTable, &me)) return;
      NSString *uuid = [[NSUUID alloc] initWithUUIDBytes:((const struct uuid_command *)lc)->uuid].UUIDString;
      NSString *file = [[@(me.dli_fname) stringByDeletingLastPathComponent] stringByAppendingPathComponent:[uuid stringByAppendingString:@".sym"]];
      NSString *text = [NSString stringWithContentsOfFile:file encoding:NSUTF8StringEncoding error:nil];
      NSMutableDictionary *t = [NSMutableDictionary new];
      for (NSString *line in [text componentsSeparatedByString:@"\n"]) {
        NSArray<NSString *> *p = [line componentsSeparatedByString:@" "];
        if (p.count == 2) t[p[0]] = @(strtoull(p[1].UTF8String, NULL, 16));
      }
      gTable = t;
      return;
    }
  }
}
static void *gameSym(const char *name) {
  void *p = dlsym(RTLD_MAIN_ONLY, name);
  if (p) return p;
  if (!gTable) loadTable();
  NSNumber *a = gTable[@(name)];
  return a ? (void *)(a.unsignedLongLongValue + gSlide) : NULL;
}
static void *sym(const char *name) {
  void *p = gameSym(name);
  if (!p) [gMissing addObject:@(name)];
  return p;
}
static void resolveSDL(void) {
  gMissing = [NSMutableArray new];
  S.SendKeyboardKey = sym("SDL_SendKeyboardKey");
  S.SendKeyboardText = sym("SDL_SendKeyboardText");
  S.SetKeyboardFocus = sym("SDL_SetKeyboardFocus");
  S.SetMouseFocus = sym("SDL_SetMouseFocus");
  S.SendMouseMotion = sym("SDL_SendMouseMotion");
  S.SendMouseButton = sym("SDL_SendMouseButton");
  S.SendMouseWheel = sym("SDL_SendMouseWheel");
  S.GetWindows = sym("SDL_GetWindows");
  S.free_ = sym("SDL_free");
  S.GetVersion = sym("SDL_GetVersion");
  S.GetScancodeFromName = sym("SDL_GetScancodeFromName");
  S.GetWindowSize = sym("SDL_GetWindowSize");
  S.GetWindowSizeInPixels = sym("SDL_GetWindowSizeInPixels");
  S.GetWindowFlags = sym("SDL_GetWindowFlags");
  S.GetMouseState = sym("SDL_GetMouseState");
  S.GetKeyboardFocus = sym("SDL_GetKeyboardFocus");
  S.GetMouseFocus = sym("SDL_GetMouseFocus");
  S.TextInputActive = sym("SDL_TextInputActive");
  S.AddEventWatch = sym("SDL_AddEventWatch");
}
static SDL_Window *mainWindow(void) {
  if (!S.GetWindows) return NULL;
  int n = 0;
  SDL_Window **ws = S.GetWindows(&n);
  SDL_Window *w = (ws && n > 0) ? ws[0] : NULL;
  if (ws && S.free_) S.free_(ws);
  return w;
}
static uint64_t nowNS(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

// ---------- settings ----------
static BOOL gDetached = YES;   // window never activates / takes key / sees the real mouse
static atomic_ulong gFrames;

// ---------- swizzling ----------
static IMP swap(Class c, SEL sel, IMP imp) {
  Method m = class_getInstanceMethod(c, sel);
  if (!m) { blog(@"swizzle: missing %@ %@", c, NSStringFromSelector(sel)); return NULL; }
  return method_setImplementation(m, imp);
}

static NSWindowOcclusionState (*o_occ)(id, SEL);
static NSWindowOcclusionState h_occ(id s, SEL c) { return o_occ(s, c) | NSWindowOcclusionStateVisible; }
// What macOS itself says (before the swizzle above): logged on change and shown by ping as os_visible.
static BOOL osVisible(NSWindow *w) { return (o_occ(w, @selector(occlusionState)) & NSWindowOcclusionStateVisible) != 0; }
// SDL window events (shown, hidden, minimized, occluded, ...) as the game receives them, to the bridge log.
// Only the ones that can stop rendering: shown 0x202, hidden 0x203, minimized 0x209, restored 0x20b,
// occluded 0x216 (SDL 3 numbering). The others are frequent (0x21a arrives every frame) and say nothing.
static bool sdlWindowEventWatch(void *ud, void *ev) {
  (void)ud;
  uint32_t type = *(uint32_t *)ev;
  if (type == 0x202 || type == 0x203 || type == 0x209 || type == 0x20b || type == 0x216)
    blog(@"sdl window event 0x%x", type);
  return true;
}

static BOOL (*o_canKey)(id, SEL);
static BOOL h_canKey(id s, SEL c) { return gDetached ? NO : o_canKey(s, c); }
static BOOL (*o_canMain)(id, SEL);
static BOOL h_canMain(id s, SEL c) { return gDetached ? NO : o_canMain(s, c); }

// A detached window is "parked": one level below every normal window, so it can never
// cover the operator's work (not even on a full-screen Space), and never raised by the game.
static BOOL gOurOrdering;  // set while the bridge itself reorders the window
static void park(NSWindow *w) {
  w.ignoresMouseEvents = YES;
  w.level = NSNormalWindowLevel - 1;
  w.collectionBehavior = NSWindowCollectionBehaviorManaged | NSWindowCollectionBehaviorFullScreenNone | NSWindowCollectionBehaviorIgnoresCycle;
}
static void (*o_mkof)(id, SEL, id);
static void h_mkof(NSWindow *s, SEL c, id sender) {
  if (!gDetached) { o_mkof(s, c, sender); return; }
  park(s);
  [s orderBack:nil];
}
static void (*o_orderFront)(id, SEL, id);
static void h_orderFront(NSWindow *s, SEL c, id sender) {
  if (!gDetached || gOurOrdering) { o_orderFront(s, c, sender); return; }
  park(s);
  if (!s.isVisible) [s orderBack:nil];
}
static void (*o_orderFrontRegardless)(id, SEL);
static void h_orderFrontRegardless(NSWindow *s, SEL c) {
  if (!gDetached || gOurOrdering) { o_orderFrontRegardless(s, c); return; }
  park(s);
  if (!s.isVisible) [s orderBack:nil];
}
static void (*o_activateIgn)(id, SEL, BOOL);
static void h_activateIgn(id s, SEL c, BOOL f) { if (!gDetached) o_activateIgn(s, c, f); }
static void (*o_activate)(id, SEL);
static void h_activate(id s, SEL c) { if (!gDetached) o_activate(s, c); }
// The game's message boxes (the crash box after a crash log is written, error dialogs) go through
// NSAlert. A detached client never shows one: the text goes to the bridge log and the first button
// (OK) is taken, so the game goes on as if the box had been closed.
static NSModalResponse (*o_runModal)(id, SEL);
static NSModalResponse h_runModal(NSAlert *s, SEL c) {
  if (!gDetached) return o_runModal(s, c);
  blog(@"alert suppressed: %@ | %@", s.messageText, s.informativeText);
  return NSAlertFirstButtonReturn;
}
static void (*o_beginSheet)(id, SEL, NSWindow *, void (^)(NSModalResponse));
static void h_beginSheet(NSAlert *s, SEL c, NSWindow *w, void (^done)(NSModalResponse)) {
  if (!gDetached) { o_beginSheet(s, c, w, done); return; }
  blog(@"alert suppressed: %@ | %@", s.messageText, s.informativeText);
  if (done) done(NSAlertFirstButtonReturn);
}
static BOOL (*o_setPolicy)(id, SEL, NSApplicationActivationPolicy);
static BOOL h_setPolicy(id s, SEL c, NSApplicationActivationPolicy p) {
  return o_setPolicy(s, c, gDetached ? NSApplicationActivationPolicyAccessory : p);
}

// ---------- frame capture ----------
// The drawable's backing store is GPU-compressed, so pixels are fetched with a Metal blit
// into a CPU-readable texture. We remember the textures of the two most recent drawables;
// a screenshot request is served on the next nextDrawable call from the older one, which
// the game has finished rendering.
static pthread_mutex_t gFrameLock = PTHREAD_MUTEX_INITIALIZER;
static id<MTLTexture> gTexCur, gTexPrev;
typedef void (^ShotBlock)(id<MTLTexture> tex);
static NSMutableArray<ShotBlock> *gShotWaiters;

static id (*o_nextDrawable)(id, SEL);
static id h_nextDrawable(CAMetalLayer *layer, SEL c) {
  if (layer.framebufferOnly) layer.framebufferOnly = NO;  // lets us blit from the drawable
  id<CAMetalDrawable> d = o_nextDrawable(layer, c);
  atomic_fetch_add(&gFrames, 1);
  NSArray<ShotBlock> *waiters = nil;
  id<MTLTexture> ready = nil;
  pthread_mutex_lock(&gFrameLock);
  if (d) { gTexPrev = gTexCur; gTexCur = d.texture; }
  if (gShotWaiters.count && gTexPrev) {
    waiters = [gShotWaiters copy];
    [gShotWaiters removeAllObjects];
    ready = gTexPrev;
  }
  pthread_mutex_unlock(&gFrameLock);
  if (waiters) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      for (ShotBlock b in waiters) b(ready);
    });
  }
  return d;
}

static NSData *readTexture(id<MTLTexture> tex, size_t *w, size_t *h, NSString **error) {
  MTLPixelFormat fmt = tex.pixelFormat;
  if (fmt != MTLPixelFormatBGRA8Unorm && fmt != MTLPixelFormatBGRA8Unorm_sRGB) {
    *error = [NSString stringWithFormat:@"unsupported pixel format %lu", (unsigned long)fmt]; return nil;
  }
  static id<MTLCommandQueue> queue;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ queue = [tex.device newCommandQueue]; });
  *w = tex.width; *h = tex.height;
  MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:fmt width:*w height:*h mipmapped:NO];
  td.storageMode = MTLStorageModeShared;
  id<MTLTexture> dst = [tex.device newTextureWithDescriptor:td];
  id<MTLCommandBuffer> cb = [queue commandBuffer];
  id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
  [blit copyFromTexture:tex sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0) sourceSize:MTLSizeMake(*w, *h, 1)
              toTexture:dst destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0, 0, 0)];
  [blit endEncoding];
  [cb commit];
  [cb waitUntilCompleted];
  if (cb.error) { *error = cb.error.localizedDescription; return nil; }
  NSMutableData *data = [NSMutableData dataWithLength:*w * *h * 4];
  [dst getBytes:data.mutableBytes bytesPerRow:*w * 4 fromRegion:MTLRegionMake2D(0, 0, *w, *h) mipmapLevel:0];
  return data;
}

static NSDictionary *writeTexture(id<MTLTexture> tex, NSString *path, double scale, double quality) {
  size_t w = 0, h = 0; NSString *error = nil;
  NSData *data = readTexture(tex, &w, &h, &error);
  if (!data) return @{@"ok": @NO, @"error": error ?: @"read failed"};
  size_t bpr = w * 4;
  CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGDataProviderRef dp = CGDataProviderCreateWithCFData((__bridge CFDataRef)data);
  CGImageRef img = CGImageCreate(w, h, 8, 32, bpr, cs, kCGBitmapByteOrder32Little | kCGImageAlphaNoneSkipFirst, dp, NULL, false, kCGRenderingIntentDefault);
  CGImageRef out = img;
  size_t ow = w, oh = h;
  if (scale > 0 && scale != 1.0) {
    ow = (size_t)llround(w * scale); oh = (size_t)llround(h * scale);
    CGContextRef ctx = CGBitmapContextCreate(NULL, ow, oh, 8, 0, cs, kCGBitmapByteOrder32Little | kCGImageAlphaNoneSkipFirst);
    if (!ctx) { // a scale that leaves no picture
      CGImageRelease(img); CGDataProviderRelease(dp); CGColorSpaceRelease(cs);
      return @{@"ok": @NO, @"error": @"bad scale"};
    }
    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
    CGContextDrawImage(ctx, CGRectMake(0, 0, ow, oh), img);
    out = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
  }
  BOOL jpg = [path.pathExtension.lowercaseString hasPrefix:@"jp"];
  CGImageDestinationRef dst = CGImageDestinationCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:path],
      (__bridge CFStringRef)(jpg ? @"public.jpeg" : @"public.png"), 1, NULL);
  BOOL ok = NO;
  if (dst) {
    CGImageDestinationAddImage(dst, out, jpg ? (__bridge CFDictionaryRef)@{(id)kCGImageDestinationLossyCompressionQuality: @(quality > 0 ? quality : 0.8)} : NULL);
    ok = CGImageDestinationFinalize(dst);
    CFRelease(dst);
  }
  if (out != img) CGImageRelease(out);
  CGImageRelease(img); CGDataProviderRelease(dp); CGColorSpaceRelease(cs);
  if (!ok) return @{@"ok": @NO, @"error": @"could not write image"};
  return @{@"ok": @YES, @"path": path, @"width": @(ow), @"height": @(oh), @"src_width": @(w), @"src_height": @(h)};
}

static NSDictionary *screenshot(NSDictionary *req) {
  NSString *path = req[@"path"];
  if (!path.length) return @{@"ok": @NO, @"error": @"path required"};
  double scale = [req[@"scale"] doubleValue], quality = [req[@"quality"] doubleValue];
  if (scale < 0 || scale > 4) return @{@"ok": @NO, @"error": @"scale must be from 0 to 4"};
  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  __block NSDictionary *res = nil;
  ShotBlock b = ^(id<MTLTexture> tex) {
    @try { res = writeTexture(tex, path, scale, quality); }
    @catch (NSException *e) { res = @{@"ok": @NO, @"error": [NSString stringWithFormat:@"exception: %@", e.reason]}; }
    dispatch_semaphore_signal(sem);
  };
  pthread_mutex_lock(&gFrameLock);
  [gShotWaiters addObject:[b copy]];
  pthread_mutex_unlock(&gFrameLock);
  if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)))
    return @{@"ok": @NO, @"error": @"no frame within 3s (game not rendering?)"};
  return res;
}

// ---------- commands that must run on the game's main thread ----------
static NSDictionary *err(NSString *m) { return @{@"ok": @NO, @"error": m}; }

// The type of every field a request or step may carry, whatever its op; nil when they are all fine. JSON null (what NaN
// becomes in JSON.stringify) arrives as NSNull: asked for a number on the main thread it ended the game.
static bool isNumber(id v) { return [v isKindOfClass:NSNumber.class] && isfinite([v floatValue]); }
static NSDictionary *checkFields(NSDictionary *r) {
  if (![r isKindOfClass:NSDictionary.class]) return err(@"not an object");
  NSString *bad = nil;
  for (NSString *k in @[@"x", @"y", @"ms", @"button", @"scancode", @"scale", @"quality", @"limit"])
    if (r[k] && !isNumber(r[k])) bad = [k stringByAppendingString:@" must be a finite number"];
  for (NSString *k in @[@"down", @"detached"])
    if (r[k] && !isNumber(r[k])) bad = [k stringByAppendingString:@" must be true or false"];
  for (NSString *k in @[@"key", @"text", @"path", @"code", @"order"])
    if (r[k] && !([r[k] isKindOfClass:NSString.class] && [r[k] UTF8String])) bad = [k stringByAppendingString:@" must be a string"];
  if (r[@"steps"] && ![r[@"steps"] isKindOfClass:NSArray.class]) bad = @"steps must be a list";
  if (r[@"frame"]) {
    NSArray *f = r[@"frame"];
    if (![f isKindOfClass:NSArray.class] || f.count != 4) bad = @"frame must be a list of 4 numbers";
    else for (id v in f) if (!isNumber(v)) bad = @"frame must be a list of 4 numbers";
  }
  if ([r[@"op"] isEqual:@"mouse_move"] && !(r[@"x"] && r[@"y"])) bad = @"x and y required";
  if ([r[@"op"] isEqual:@"mouse_button"] && !r[@"button"]) bad = @"button required";
  if ([r[@"op"] isEqual:@"text"] && !r[@"text"]) bad = @"text required";
  return bad ? err([NSString stringWithFormat:@"%@: %@", r[@"op"], bad]) : nil;
}
// An exception that leaves a block on the main thread ends the game: it becomes an error reply.
static NSDictionary *guarded(NSDictionary *(^block)(void)) {
  @try { return block(); }
  @catch (NSException *e) { return err([NSString stringWithFormat:@"exception: %@", e.reason]); }
}

// Runs block on the main thread and waits up to 5 s. A request that has not started by then is cancelled: it never
// runs, so what was reported as failed cannot happen later. With keep it stays queued (releases: late beats never).
enum { QUEUED, STARTED, CANCELLED };
static NSDictionary *runOnMain(BOOL keep, NSDictionary *(^block)(void)) {
  if (pthread_main_np()) return block();
  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  __block NSDictionary *res = nil;
  __block atomic_int state = QUEUED;
  dispatch_async(dispatch_get_main_queue(), ^{
    int q = QUEUED;
    if (!atomic_compare_exchange_strong(&state, &q, STARTED)) return;
    res = guarded(block);
    dispatch_semaphore_signal(sem);
  });
  if (!dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC))) return res;
  if (keep) return err(@"main thread did not finish the release within 5s; it stays queued and will still run");
  int q = QUEUED;
  if (atomic_compare_exchange_strong(&state, &q, CANCELLED))
    return err(@"main thread did not service the request within 5s; it is cancelled and will not run");
  return err(@"main thread started the request but did not finish it within 5s; it may have taken effect");
}
static NSDictionary *onMain(NSDictionary *(^block)(void)) { return runOnMain(NO, block); }

static NSDictionary *OK(void) { return @{@"ok": @YES}; }

static void assertFocus(SDL_Window *w) {
  if (!gDetached) return;
  if (S.GetKeyboardFocus && S.GetKeyboardFocus() != w && S.SetKeyboardFocus) S.SetKeyboardFocus(w);
}

static NSDictionary *info(void) {
  SDL_Window *w = mainWindow();
  NSMutableDictionary *d = [@{@"ok": @YES, @"pid": @(getpid()), @"frames": @(atomic_load(&gFrames)),
                              @"detached": @(gDetached), @"missing_symbols": gMissing} mutableCopy];
  if (S.GetVersion) { int v = S.GetVersion(); d[@"sdl"] = [NSString stringWithFormat:@"%d.%d.%d", v / 1000000, (v / 1000) % 1000, v % 1000]; }
  if (w) {
    int ww = 0, wh = 0, pw = 0, ph = 0; float mx = 0, my = 0;
    if (S.GetWindowSize) S.GetWindowSize(w, &ww, &wh);
    if (S.GetWindowSizeInPixels) S.GetWindowSizeInPixels(w, &pw, &ph);
    if (S.GetMouseState) S.GetMouseState(&mx, &my);
    d[@"window"] = @{@"w": @(ww), @"h": @(wh), @"pixel_w": @(pw), @"pixel_h": @(ph),
                     @"flags": @(S.GetWindowFlags ? S.GetWindowFlags(w) : 0),
                     @"keyboard_focus": @(S.GetKeyboardFocus && S.GetKeyboardFocus() == w),
                     @"mouse_focus": @(S.GetMouseFocus && S.GetMouseFocus() == w),
                     @"text_input": @(S.TextInputActive && S.TextInputActive(w))};
    d[@"mouse"] = @{@"x": @(mx), @"y": @(my)};
  }
  NSMutableArray *nsw = [NSMutableArray new];
  for (NSWindow *x in NSApp.windows) {
    NSRect f = x.frame;
    [nsw addObject:@{@"title": x.title ?: @"", @"visible": @(x.isVisible), @"key": @(x.isKeyWindow),
                     @"number": @(x.windowNumber), @"ignores_mouse": @(x.ignoresMouseEvents), @"level": @(x.level),
                     @"os_visible": @(osVisible(x)), @"on_active_space": @(x.isOnActiveSpace),
                     @"frame": @[@(f.origin.x), @(f.origin.y), @(f.size.width), @(f.size.height)]}];
  }
  d[@"ns_windows"] = nsw;
  d[@"app_active"] = @(NSApp.isActive);
  return d;
}

// Every connection that holds each key (by scancode) and mouse button; none is up. Main thread only.
static NSMutableSet<NSNumber *> *gKeyBy[512], *gButtonBy[256];
static void setHold(NSMutableSet<NSNumber *> *__strong *by, bool down, int conn) {
  if (!down) { [*by removeAllObjects]; return; }
  if (!*by) *by = [NSMutableSet new];
  [*by addObject:@(conn)];
}
static int scancodeOf(NSDictionary *r) {
  int sc = [r[@"scancode"] intValue];
  if (!sc && [r[@"key"] isKindOfClass:NSString.class] && S.GetScancodeFromName) sc = S.GetScancodeFromName([r[@"key"] UTF8String]);
  return sc;
}

static NSDictionary *inputOp(NSString *op, NSDictionary *r, int conn) {
  SDL_Window *w = mainWindow();
  if (!w) return err(@"no game window yet");
  assertFocus(w);
  uint64_t ts = nowNS();
  if ([op isEqual:@"key"]) {
    int sc = scancodeOf(r);
    if (sc <= 0 || sc >= 512) return err([NSString stringWithFormat:@"unknown key %@", r[@"key"] ?: r[@"scancode"]]);
    if (!S.SendKeyboardKey) return err(@"SDL_SendKeyboardKey missing");
    S.SendKeyboardKey(ts, 1, 0, sc, [r[@"down"] boolValue]);
    setHold(&gKeyBy[sc], [r[@"down"] boolValue], conn);
    return OK();
  }
  if ([op isEqual:@"text"]) {
    if (!S.SendKeyboardText) return err(@"SDL_SendKeyboardText missing");
    S.SendKeyboardText([r[@"text"] UTF8String]);
    return OK();
  }
  if ([op isEqual:@"mouse_move"]) {
    if (!S.SendMouseMotion) return err(@"SDL_SendMouseMotion missing");
    S.SendMouseMotion(ts, w, 1, false, [r[@"x"] floatValue], [r[@"y"] floatValue]);
    return OK();
  }
  if ([op isEqual:@"mouse_button"]) {
    if (!S.SendMouseButton) return err(@"SDL_SendMouseButton missing");
    int b = [r[@"button"] intValue];
    if (b < 1 || b > 5) return err([NSString stringWithFormat:@"unknown button %@", r[@"button"]]);
    S.SendMouseButton(ts, w, 1, b, [r[@"down"] boolValue]);
    setHold(&gButtonBy[b], [r[@"down"] boolValue], conn);
    return OK();
  }
  if ([op isEqual:@"mouse_wheel"]) {
    if (!S.SendMouseWheel) return err(@"SDL_SendMouseWheel missing");
    S.SendMouseWheel(ts, w, 1, [r[@"x"] floatValue], [r[@"y"] floatValue], 0);
    return OK();
  }
  return nil;
}

// Ends this connection's hold on the key or button of a release (down false); the key goes up only if no other
// connection holds it. False when this connection did not hold it. Main thread only.
static bool dropHold(NSDictionary *up, int conn) {
  bool key = [up[@"op"] isEqual:@"key"];
  int i = key ? scancodeOf(up) : (uint8_t)[up[@"button"] intValue];
  NSMutableSet<NSNumber *> *by = !key ? gButtonBy[i] : i > 0 && i < 512 ? gKeyBy[i] : nil;
  if (![by containsObject:@(conn)]) return false;
  [by removeObject:@(conn)];
  if (!by.count) inputOp(up[@"op"], up, conn);
  return true;
}

// Drops what a closed connection still holds. Queued behind its last input and never cancelled.
static void releaseHeldBy(int conn) {
  dispatch_async(dispatch_get_main_queue(), ^{
    int n = 0;
    for (int b = 0; b < 256; b++) n += dropHold(@{@"op": @"mouse_button", @"button": @(b), @"down": @NO}, conn);
    for (int k = 1; k < 512; k++) n += dropHold(@{@"op": @"key", @"scancode": @(k), @"down": @NO}, conn);
    if (n) blog(@"connection %d closed: dropped its hold on %d keys and buttons", conn, n);
  });
}

static NSDictionary *windowOp(NSDictionary *r) {
  if (r[@"detached"]) gDetached = [r[@"detached"] boolValue];
  if (r[@"detached"] && !gDetached) [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
  gOurOrdering = YES;
  @try { for (NSWindow *x in NSApp.windows) {
    if (!x.isVisible && !r[@"order"]) continue;
    if (r[@"detached"]) {
      if (gDetached) park(x);
      else { x.ignoresMouseEvents = NO; x.level = NSNormalWindowLevel; x.collectionBehavior = NSWindowCollectionBehaviorDefault; }
    }
    NSArray *f = r[@"frame"];
    if ([f isKindOfClass:NSArray.class] && f.count == 4)
      [x setFrame:NSMakeRect([f[0] doubleValue], [f[1] doubleValue], [f[2] doubleValue], [f[3] doubleValue]) display:YES];
    NSString *order = r[@"order"];
    // "front" on a detached window means: visible on top for watching, still untouchable
    if ([order isEqual:@"front"]) { x.level = gDetached ? NSFloatingWindowLevel : NSNormalWindowLevel; [x orderFrontRegardless]; }
    else if ([order isEqual:@"back"]) { if (gDetached) park(x); [x orderBack:nil]; }
    else if ([order isEqual:@"out"]) [x orderOut:nil];
  } } @finally { gOurOrdering = NO; } // a frame AppKit refuses must not let the game raise its window
  if (r[@"detached"] && !gDetached) [NSApp activateIgnoringOtherApps:YES];
  return info();
}

// ---------- in-process state queries (read-only Lua) ----------
// The client simulates the whole game, so everything a player could learn is already in
// this process. We evaluate read-only Lua in the scenario's own Lua state and return a
// string. Nothing is sent to the server. Callers must not mutate game state: a client
// that changes its own simulation desyncs and gets dropped by the server.
//
// Offsets are for Factorio 2.1.25 to 2.1.28 arm64 (see docs/bridge.md, "Porting to a new version").
#define OFF_GAME_SCENARIO 0x78       // Game -> Scenario*
#define OFF_SCENARIO_LUACONTEXT 0x608 // Scenario -> LuaContext*
#define OFF_SCRIPT_LUASTATE 0x68     // LuaGameScript -> lua_State*
typedef struct lua_State lua_State;
static struct {
  void **global;                       // GlobalContext *global
  void *(*getGameSafe)(void *globalContext);
  void *(*getDefaultScript)(void *luaContext);
  void *(*getLocalPlayer)(void *game);
  void *(*getOutputConsole)(void *player);
  int (*loadstring)(lua_State *, const char *);
  int (*pcallk)(lua_State *, int, int, int, int, void *);
  const char *(*tolstring)(lua_State *, int, size_t *);
  int (*gettop)(lua_State *);
  void (*settop)(lua_State *, int);
  int (*sethook)(lua_State *, void (*fn)(lua_State *, void *), int mask, int count);
  void (*(*gethook)(lua_State *))(lua_State *, void *);
  int (*gethookmask)(lua_State *);
  int (*gethookcount)(lua_State *);
  int (*error)(lua_State *, const char *fmt, ...);
} F;
static void resolveGame(void) {
  F.global = gameSym("global");
  F.getGameSafe = gameSym("_ZN13GlobalContext11getGameSafeEv");
  F.getDefaultScript = gameSym("_ZN10LuaContext16getDefaultScriptEv");
  F.getLocalPlayer = gameSym("_ZN4Game14getLocalPlayerEv");
  F.getOutputConsole = gameSym("_ZN6Player16getOutputConsoleEv");
  F.loadstring = gameSym("luaL_loadstring");
  F.pcallk = gameSym("lua_pcallk");
  F.tolstring = gameSym("lua_tolstring");
  F.gettop = gameSym("lua_gettop");
  F.settop = gameSym("lua_settop");
  F.sethook = gameSym("lua_sethook");
  F.gethook = gameSym("lua_gethook");
  F.gethookmask = gameSym("lua_gethookmask");
  F.gethookcount = gameSym("lua_gethookcount");
  F.error = gameSym("luaL_error");
  NSMutableArray *gone = [NSMutableArray new];
  if (!F.sethook) [gone addObject:@"lua_sethook"];
  if (!F.gethook) [gone addObject:@"lua_gethook"];
  if (!F.gethookmask) [gone addObject:@"lua_gethookmask"];
  if (!F.gethookcount) [gone addObject:@"lua_gethookcount"];
  if (!F.error) [gone addObject:@"luaL_error"];
  if (gone.count) blog(@"warning: missing %@: lua queries run without a time limit", [gone componentsJoinedByString:@", "]);
}
// Stops a runaway query: a Lua count hook looks at the clock every LUA_CHECK_EVERY VM instructions and raises an error
// past the deadline. From then on it fires on every instruction, so a pcall inside the query cannot carry on.
// It cannot interrupt a C function: one long call runs to its end first.
#define LUA_LIMIT_S 3
#define LUA_CHECK_EVERY 100 // about a dozen calls: 1000 let a loop of 20 ms scans run 2.5 s past the deadline
#define LUA_COUNT_MASK 8 // LUA_MASKCOUNT
static uint64_t gLuaDeadline; // main thread only
static void luaLimitHook(lua_State *l, void *ar) {
  (void)ar;
  if (nowNS() < gLuaDeadline) return;
  F.sethook(l, luaLimitHook, LUA_COUNT_MASK, 1);
  F.error(l, "query stopped after %d s", LUA_LIMIT_S);
}
// reads a pointer without risking a crash on a bad address
static bool readPtr(uintptr_t addr, uintptr_t *out) {
  vm_size_t got = 0;
  return addr > 0x1000 && vm_read_overwrite(mach_task_self(), addr, sizeof *out, (vm_address_t)out, &got) == KERN_SUCCESS && got == sizeof *out && *out > 0x1000;
}
// Must run on the main thread. Main-queue blocks are serviced inside SDL's event pump
// (MainLoop::prePrepare -> processEvents), which the game runs after the update thread
// has finished a tick and before it starts the next one, so the game state is quiescent.
static NSDictionary *luaOnMain(NSString *code) {
  if (!F.global || !F.getGameSafe || !F.getDefaultScript || !F.loadstring || !F.pcallk || !F.tolstring || !F.gettop || !F.settop)
    return err(@"game symbols missing (unsupported Factorio version)");
  if (!*F.global) return err(@"game not initialised");
  uintptr_t game = (uintptr_t)F.getGameSafe(*F.global), scenario = 0, ctx = 0, L = 0;
  if (!game) return err(@"not in a game");
  if (!readPtr(game + OFF_GAME_SCENARIO, &scenario) || !readPtr(scenario + OFF_SCENARIO_LUACONTEXT, &ctx)) return err(@"no scenario");
  uintptr_t script = (uintptr_t)F.getDefaultScript((void *)ctx);
  if (!script || !readPtr(script + OFF_SCRIPT_LUASTATE, &L)) return err(@"no scenario script");
  lua_State *l = (lua_State *)L;
  int top = F.gettop(l);
  NSDictionary *res;
  bool limit = F.sethook && F.gethook && F.gethookmask && F.gethookcount && F.error;
  void (*hook)(lua_State *, void *) = limit ? F.gethook(l) : NULL;
  int mask = limit ? F.gethookmask(l) : 0, count = limit ? F.gethookcount(l) : 0;
  gLuaDeadline = nowNS() + LUA_LIMIT_S * NSEC_PER_SEC;
  if (limit) F.sethook(l, luaLimitHook, LUA_COUNT_MASK, LUA_CHECK_EVERY);
  if (F.loadstring(l, code.UTF8String) != 0 || F.pcallk(l, 0, 1, 0, 0, NULL) != 0) {
    const char *m = F.tolstring(l, -1, NULL);
    res = err([NSString stringWithFormat:@"lua: %s", m ?: "?"]);
  } else {
    size_t len = 0;
    const char *v = F.tolstring(l, -1, &len);
    NSString *str = v ? [[NSString alloc] initWithBytes:v length:len encoding:NSUTF8StringEncoding] : nil;
    res = @{@"ok": @YES, @"result": str ?: (id)NSNull.null};
  }
  F.settop(l, top);
  if (limit) F.sethook(l, hook, mask, count); // as the game had it
  return res;
}
// The player's on-screen console (chat, pings, game messages), newest first.
// OutputConsole holds a std::list<Item> at +0x8; a list node carries the Item at +0x10:
// tick, then the rendered text as a std::string at node+0x18.
static bool readBytes(uintptr_t addr, void *out, size_t n) {
  vm_size_t got = 0;
  return addr > 0x1000 && vm_read_overwrite(mach_task_self(), addr, n, (vm_address_t)out, &got) == KERN_SUCCESS && got == n;
}
static NSString *readStdString(uintptr_t addr) {
  uint8_t raw[24];
  if (!readBytes(addr, raw, sizeof raw)) return nil;
  if (raw[23] & 0x80) {  // long form: pointer, size
    uintptr_t ptr; uint64_t size;
    memcpy(&ptr, raw, 8); memcpy(&size, raw + 8, 8);
    if (size > 65536) return nil;
    NSMutableData *d = [NSMutableData dataWithLength:size];
    if (size && !readBytes(ptr, d.mutableBytes, size)) return nil;
    return [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding];
  }
  return [[NSString alloc] initWithBytes:raw length:raw[23] encoding:NSUTF8StringEncoding];
}
// LocalisedString: std::string at +0 (a literal or a locale key), kind byte at +0x18,
// std::vector<LocalisedString> of parameters at +0x20; element size 0x58.
static id readLocalised(uintptr_t addr, int depth) {
  NSString *s = readStdString(addr);
  uint8_t kind = 0; uintptr_t begin = 0, end = 0;
  if (!s || !readBytes(addr + 0x18, &kind, 1)) return NSNull.null;
  NSMutableArray *params = [NSMutableArray new];
  if (depth < 5 && readPtr(addr + 0x20, &begin) && readPtr(addr + 0x28, &end) && end >= begin && (end - begin) % 0x58 == 0 && (end - begin) / 0x58 <= 32)
    for (uintptr_t p = begin; p < end; p += 0x58) [params addObject:readLocalised(p, depth + 1)];
  return @{@"s": s, @"kind": @(kind), @"params": params};
}
static NSDictionary *consoleOnMain(NSUInteger limit) {
  if (!F.global || !F.getGameSafe || !F.getLocalPlayer || !F.getOutputConsole) return err(@"game symbols missing (unsupported Factorio version)");
  if (!*F.global) return err(@"game not initialised");
  void *game = F.getGameSafe(*F.global);
  void *player = game ? F.getLocalPlayer(game) : NULL;
  if (!player) return err(@"not in a game");
  uintptr_t console = (uintptr_t)F.getOutputConsole(player), sentinel = console + 0x8, node = 0;
  NSMutableArray *items = [NSMutableArray new];
  if (!readPtr(console + 0x10, &node)) return err(@"console unreadable");
  while (node != sentinel && items.count < limit) {
    uint64_t tick = 0;
    NSString *text = readStdString(node + 0x18);
    if (!readBytes(node + 0x10, &tick, sizeof tick) || !text) break;
    [items addObject:@{@"tick": @(tick), @"from": text, @"message": readLocalised(node + 0x30, 0)}];
    if (!readPtr(node + 0x8, &node)) break;
  }
  return @{@"ok": @YES, @"items": items};
}

static NSDictionary *luaOp(NSDictionary *r) {
  NSString *code = r[@"code"];
  if (![code isKindOfClass:NSString.class]) return err(@"code required");
  return onMain(^{ return luaOnMain(code); });
}

// ---------- the game's own GUI widgets (read-only) ----------
// The game draws every window (entity windows, the recipe picker, the research screen) with
// its own toolkit, agui. Where a widget sits on screen is what a player sees, so listing the
// visible widgets with their class and rectangle (nothing else) is fair. Only exported const functions are called,
// on the main thread, on widgets reached from agui::Gui::instance; the class name comes from
// the C++ type info (Itanium ABI), read with fault-safe reads. Nothing is written.
static struct {
  void **instance;                                   // agui::Gui::instance
  void *(*getTop)(void *gui);                        // agui::Gui::getTop() const
  size_t (*childCount)(void *w);                     // agui::Widget::getChildCount() const
  void *(*childAt)(void *w, unsigned i);             // agui::Widget::getChildAt(unsigned) const
  bool (*isVisible)(void *w);                        // agui::Widget::isVisible() const
  uint64_t (*absPos)(void *w);                       // agui::Widget::getAbsolutePosition() const: Point {int x, y}
  struct { int32_t x, y, w, h; } (*sizeRect)(void *w); // agui::Widget::getSizeRectangle() const
  size_t (*privCount)(void *w);                      // agui::Widget::getPrivateChildCount() const
  void *(*privAt)(void *w, unsigned i);              // agui::Widget::getPrivateChildAt(unsigned) const
  bool (*isToggled)(void *button);                   // agui::Button::isToggled() const
} G;
static void resolveGui(void) {
  G.instance = gameSym("_ZN4agui3Gui8instanceE");
  G.getTop = gameSym("_ZNK4agui3Gui6getTopEv");
  G.childCount = gameSym("_ZNK4agui6Widget13getChildCountEv");
  G.childAt = gameSym("_ZNK4agui6Widget10getChildAtEj");
  G.isVisible = gameSym("_ZNK4agui6Widget9isVisibleEv");
  G.absPos = gameSym("_ZNK4agui6Widget19getAbsolutePositionEv");
  G.sizeRect = gameSym("_ZNK4agui6Widget16getSizeRectangleEv");
  G.privCount = gameSym("_ZNK4agui6Widget20getPrivateChildCountEv");
  G.privAt = gameSym("_ZNK4agui6Widget17getPrivateChildAtEj");
  G.isToggled = gameSym("_ZNK4agui6Button9isToggledEv");
}
// Classes known to be an agui::Button at offset 0 (their constructors build Button on the same
// object, 2.1.25), so isToggled may be asked: a pressed-in button is what the player sees selected.
static bool isPlainButton(NSString *cls) { return [cls isEqual:@"N4agui10TextButtonE"]; }
// The dynamic class of a C++ object: vtable at +0, type_info at vtable[-1], its mangled name at +8.
static NSString *className(uintptr_t obj) {
  uintptr_t vt = 0, ti = 0, np = 0;
  char raw[160] = {0};
  if (!readPtr(obj, &vt) || !readPtr(vt - 8, &ti) || !readPtr(ti + 8, &np)) return nil;
  np &= ~(1ULL << 63); // libc++ marks non-unique type names in the top bit
  for (size_t i = 0; i < sizeof raw - 1; i++) { if (!readBytes(np + i, raw + i, 1)) return nil; if (!raw[i]) break; }
  return @(raw); // mangled: "10ItemSlot", "N4agui6ButtonE"
}
typedef struct { NSMutableArray *out; NSUInteger max; } WalkCtx;
typedef struct { int32_t x0, y0, x1, y1; } Clip;
// Depth first, only what a player can see: visible widgets that are not wholly cut away by a sized
// ancestor (a list cell scrolled out of its pane, a hidden frame are left out, with all below them).
// Each entry: class, rectangle in agui units (window pixels), depth, index among its parent's
// children, the entry index of its parent, and for a text button whether it is pressed in (else null).
static void walk(void *w, int depth, NSInteger parent, int index, Clip clip, WalkCtx *c) {
  uintptr_t vt = 0;
  if (c->out.count >= c->max || depth > 64 || !readPtr((uintptr_t)w, &vt) || !G.isVisible(w)) return;
  uint64_t p = G.absPos(w);
  __typeof__(G.sizeRect(w)) r = G.sizeRect(w);
  int32_t x = (int32_t)(p & 0xffffffff), y = (int32_t)(p >> 32);
  if (r.w > 0 && r.h > 0) {
    clip = (Clip){MAX(clip.x0, x), MAX(clip.y0, y), MIN(clip.x1, x + r.w), MIN(clip.y1, y + r.h)};
    if (clip.x1 <= clip.x0 || clip.y1 <= clip.y0) return;
  }
  NSInteger me = c->out.count;
  NSString *cls = className((uintptr_t)w) ?: @"?";
  id toggled = G.isToggled && isPlainButton(cls) ? @(G.isToggled(w)) : NSNull.null;
  [c->out addObject:@[cls, @(x), @(y), @(r.w), @(r.h), @(depth), @(index), @(parent), toggled]];
  // Private children (a window's frame and content) first, numbered from -1 down; then the public ones from 0.
  size_t np = G.privCount(w), n = G.childCount(w);
  if (np > 4096 || n > 4096) return;
  for (unsigned i = 0; i < np; i++) { void *ch = G.privAt(w, i); if (ch) walk(ch, depth + 1, me, -1 - (int)i, clip, c); }
  for (unsigned i = 0; i < n; i++) { void *ch = G.childAt(w, i); if (ch) walk(ch, depth + 1, me, (int)i, clip, c); }
}
static NSDictionary *guiOnMain(NSUInteger max) {
  if (!G.instance || !G.getTop || !G.childCount || !G.childAt || !G.isVisible || !G.absPos || !G.sizeRect || !G.privCount || !G.privAt)
    return err(@"gui symbols missing (unsupported Factorio version)");
  void *gui = *G.instance;
  void *top = gui ? G.getTop(gui) : NULL;
  if (!top) return err(@"no gui");
  WalkCtx c = {[NSMutableArray new], max};
  walk(top, 0, -1, 0, (Clip){INT32_MIN, INT32_MIN, INT32_MAX, INT32_MAX}, &c);
  return @{@"ok": @YES, @"fields": @[@"class", @"x", @"y", @"w", @"h", @"depth", @"index", @"parent", @"toggled"], @"widgets": c.out,
           @"truncated": @(c.out.count >= max)};
}

// The connection this thread serves (set in connThread).
static _Thread_local int tConn, tFd = -1;
static bool peerGone(int fd) {
  struct pollfd p = {fd, POLLHUP, 0};
  return poll(&p, 1, 0) > 0 && (p.revents & (POLLHUP | POLLERR | POLLNVAL));
}
// Waits ms; false as soon as the connection is closed (checked every 20 ms).
static bool waitMs(double ms, int fd) {
  uint64_t end = nowNS() + (uint64_t)(MAX(ms, 0) * 1e6);
  for (;;) {
    if (peerGone(fd)) return false;
    uint64_t t = nowNS();
    if (t >= end) return true;
    usleep((useconds_t)MIN((end - t) / 1000 + 1, 20000));
  }
}
static bool isRelease(NSDictionary *r) {
  return ([r[@"op"] isEqual:@"key"] || [r[@"op"] isEqual:@"mouse_button"]) && ![r[@"down"] boolValue];
}

static NSDictionary *handle(NSDictionary *r);
static NSDictionary *handleSeq(NSDictionary *r) {
  NSArray *steps = r[@"steps"];
  if (![steps isKindOfClass:NSArray.class]) return err(@"steps required");
  NSUInteger i = 0;
  for (NSDictionary *st in steps) {
    NSDictionary *res = checkFields(st);
    if (res) ; // a bad value: the step fails
    else if ([st[@"op"] isEqual:@"wait"]) res = waitMs([st[@"ms"] doubleValue], tFd) ? OK() : err(@"connection closed");
    else res = handle(st);
    if (![res[@"ok"] boolValue]) {
      // the rest does not run, except its releases of what this connection holds: a step that failed half way must not
      // leave a key down, nor take one from another connection
      int conn = tConn;
      for (NSUInteger j = i + 1; j < steps.count; j++) {
        NSDictionary *up = steps[j];
        if (!checkFields(up) && isRelease(up)) dispatch_async(dispatch_get_main_queue(), ^{ dropHold(up, conn); });
      }
      return @{@"ok": @NO, @"error": res[@"error"] ?: @"?", @"failed_step": @(i)};
    }
    i++;
  }
  return @{@"ok": @YES, @"steps": @(i)};
}

static NSDictionary *handle(NSDictionary *r) {
  NSDictionary *bad = checkFields(r);
  if (bad) return bad;
  NSString *op = r[@"op"];
  if (![op isKindOfClass:NSString.class]) return err(@"op required");
  if ([op isEqual:@"ping"] || [op isEqual:@"info"]) return onMain(^{ return info(); });
  if ([op isEqual:@"screenshot"]) return screenshot(r);
  if ([op isEqual:@"seq"]) return handleSeq(r);
  if ([op isEqual:@"lua"]) return luaOp(r);
  if ([op isEqual:@"console"]) { NSUInteger n = [r[@"limit"] unsignedIntegerValue] ?: 50; return onMain(^{ return consoleOnMain(n); }); }
  if ([op isEqual:@"window"]) return onMain(^{ return windowOp(r); });
  if ([op isEqual:@"gui"]) { NSUInteger n = [r[@"limit"] unsignedIntegerValue] ?: 20000; return onMain(^{ return guiOnMain(n); }); }
  if ([op isEqual:@"key"] || [op isEqual:@"text"] || [op hasPrefix:@"mouse_"]) {
    int conn = tConn, fd = tFd;
    BOOL up = isRelease(r);
    return runOnMain(up, ^{
      if (!up && peerGone(fd)) return err(@"connection closed");
      return inputOp(op, r, conn) ?: err(@"bad input op");
    });
  }
  return err([NSString stringWithFormat:@"unknown op %@", op]);
}

// ---------- socket server ----------
static void *connThread(void *arg) {
  int fd = (int)(intptr_t)arg;
  static atomic_int last;
  tConn = atomic_fetch_add(&last, 1) + 1;
  tFd = fd;
  @autoreleasepool {
    NSMutableData *buf = [NSMutableData new];
    char tmp[65536];
    for (;;) {
      ssize_t n = read(fd, tmp, sizeof tmp);
      if (n <= 0) break;
      [buf appendBytes:tmp length:n];
      for (;;) {
        const char *b = buf.bytes; const char *nl = memchr(b, '\n', buf.length);
        if (!nl) break;
        @autoreleasepool {
          NSData *line = [buf subdataWithRange:NSMakeRange(0, nl - b)];
          [buf replaceBytesInRange:NSMakeRange(0, nl - b + 1) withBytes:NULL length:0];
          if (!line.length) continue;
          NSDictionary *req = [NSJSONSerialization JSONObjectWithData:line options:0 error:NULL];
          NSDictionary *res;
          @try { res = [req isKindOfClass:NSDictionary.class] ? handle(req) : err(@"invalid json"); }
          @catch (NSException *e) { res = err([NSString stringWithFormat:@"exception: %@", e.reason]); }
          NSMutableDictionary *out = [res mutableCopy];
          if ([req isKindOfClass:NSDictionary.class] && req[@"id"]) out[@"id"] = req[@"id"];
          NSMutableData *o = [[NSJSONSerialization dataWithJSONObject:out options:0 error:NULL] mutableCopy];
          [o appendBytes:"\n" length:1];
          const char *p = o.bytes; size_t left = o.length;
          while (left) { ssize_t wn = write(fd, p, left); if (wn <= 0) break; p += wn; left -= wn; }
        }
      }
    }
  }
  releaseHeldBy(tConn);
  close(fd);
  return NULL;
}

static void *serverThread(void *arg) {
  const char *path = getenv("FSWARM_SOCK");
  if (!path) { blog(@"FSWARM_SOCK not set; control socket disabled"); return NULL; }
  struct sockaddr_un a = {0}; a.sun_family = AF_UNIX;
  if (strlen(path) >= sizeof a.sun_path) { blog(@"socket path too long: %s", path); return NULL; }
  strcpy(a.sun_path, path);
  unlink(path);
  int s = socket(AF_UNIX, SOCK_STREAM, 0);
  if (bind(s, (struct sockaddr *)&a, sizeof a) || listen(s, 8)) { blog(@"bind/listen failed: %s", strerror(errno)); return NULL; }
  chmod(path, 0600);
  blog(@"listening on %s", path);
  for (;;) {
    int c = accept(s, NULL, NULL);
    if (c < 0) continue;
    int one = 1; setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
    pthread_t t; pthread_create(&t, NULL, connThread, (void *)(intptr_t)c); pthread_detach(t);
  }
  return NULL;
}

__attribute__((constructor)) static void bridgeInit(void) {
  @autoreleasepool {
    // only the game itself: do not leak into child processes
    unsetenv("DYLD_INSERT_LIBRARIES");
    const char *lp = getenv("FSWARM_LOG");
    if (lp) gLog = fopen(lp, "a");
    if (getenv("FSWARM_ATTACHED")) gDetached = NO;
    gShotWaiters = [NSMutableArray new];
    resolveSDL();
    resolveGame();
    resolveGui();
    blog(@"loaded into pid %d, detached=%d, missing SDL symbols: %@", getpid(), gDetached, [gMissing componentsJoinedByString:@","]);

    o_occ = (void *)swap(NSWindow.class, @selector(occlusionState), (IMP)h_occ);
    o_canKey = (void *)swap(NSWindow.class, @selector(canBecomeKeyWindow), (IMP)h_canKey);
    o_canMain = (void *)swap(NSWindow.class, @selector(canBecomeMainWindow), (IMP)h_canMain);
    o_mkof = (void *)swap(NSWindow.class, @selector(makeKeyAndOrderFront:), (IMP)h_mkof);
    o_orderFront = (void *)swap(NSWindow.class, @selector(orderFront:), (IMP)h_orderFront);
    o_orderFrontRegardless = (void *)swap(NSWindow.class, @selector(orderFrontRegardless), (IMP)h_orderFrontRegardless);
    o_activateIgn = (void *)swap(NSApplication.class, @selector(activateIgnoringOtherApps:), (IMP)h_activateIgn);
    o_activate = (void *)swap(NSApplication.class, @selector(activate), (IMP)h_activate);
    o_setPolicy = (void *)swap(NSApplication.class, @selector(setActivationPolicy:), (IMP)h_setPolicy);
    o_runModal = (void *)swap(NSAlert.class, @selector(runModal), (IMP)h_runModal);
    o_beginSheet = (void *)swap(NSAlert.class, @selector(beginSheetModalForWindow:completionHandler:), (IMP)h_beginSheet);
    o_nextDrawable = (void *)swap(CAMetalLayer.class, @selector(nextDrawable), (IMP)h_nextDrawable);
    [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidChangeOcclusionStateNotification object:nil queue:nil
      usingBlock:^(NSNotification *n) { NSWindow *w = n.object; blog(@"occlusion: window %ld os_visible=%d", (long)w.windowNumber, osVisible(w)); }];
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidChangeOcclusionStateNotification object:nil queue:nil
      usingBlock:^(NSNotification *n) { (void)n; blog(@"occlusion: app visible=%d", (NSApp.occlusionState & NSApplicationOcclusionStateVisible) != 0); }];
    if (S.AddEventWatch) S.AddEventWatch(sdlWindowEventWatch, NULL);

    // keep the game loop at full speed while in the background (no App Nap)
    static id activity; (void)activity;
    activity = [[NSProcessInfo processInfo] beginActivityWithOptions:(NSActivityUserInitiated | NSActivityLatencyCritical)
                                                              reason:@"factorio-swarm agent client"];
    pthread_t t; pthread_create(&t, NULL, serverThread, NULL); pthread_detach(t);
  }
}
