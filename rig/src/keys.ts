// Default Factorio 2.x keybindings (control name -> SDL scancode name understood by the bridge `key` op).
// Mouse controls are listed with the bridge button number. If a player rebinds keys in the
// game's options, change them here too.

export const KEYS = {
  'move-up': 'W',
  'move-down': 'S',
  'move-left': 'A',
  'move-right': 'D',
  'open-character-gui': 'E',
  'confirm-gui': 'Return',
  'toggle-driving': 'Return', // in the world: into the vehicle beside the player, or out of it
  'toggle-menu': 'Escape', // also closes the open GUI
  'toggle-map': 'M',
  'open-technology-gui': 'T',
  'toggle-console': '`', // chat / console line
  'rotate': 'R',
  'pipette': 'Q',
  'clear-cursor': 'Q',
  'drop-cursor': 'Z',
  'pick-items': 'F',
  'show-info': 'Left Option', // alt mode (default Left Alt; SDL names that key "Left Option" on macOS, "Left Alt" is unknown to the bridge)
  'production-statistics': 'P',
  'command': 'Left Command', // the game's "Control" in keyboard shortcuts on macOS (copy, paste, cut, undo); Left Ctrl does nothing there
  'blueprint-library': 'B',
  'shoot-enemy': 'Space', // the nearest enemy; C is shoot-selected (measured on 2.1.28)
  'focus-search': 'F', // with Left Ctrl
  'brush-smaller': 'Keypad -', // the area a floor tile is laid on (measured on 2.1.28)
} as const;

export type Control = keyof typeof KEYS;

export const MOUSE = {
  left: 1, // build, select, open GUI, click slot
  middle: 2,
  right: 3, // mine, deconstruct, pick half a stack, craft 5
  useItem: 3, // the game's "use item": throws or fires what the hand holds (grenade, cliff explosives, a targeting remote); left does nothing (measured on 2.1.28)
} as const;
