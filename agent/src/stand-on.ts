// Which planet the agent's own position is on, said wherever the model reads that position. Coordinates alone read the same on every
// planet: an agent on NAUVIS took itself to be on Vulcanus from what the board said of another agent's places there.
// The surface is the body's (self's body_surface), never the viewed one.
const platform = (surface: string) => /^platform-/.test(surface);
// A platform's name is text a player typed: quoted and cut.
const name = (surface: string, ship?: string) =>
  (platform(surface) ? `a space platform${ship ? ` ${JSON.stringify(ship.slice(0, 40))}` : ''}` : surface.toUpperCase());

/** The field beside a result's own position. Nothing when the surface was not read. */
export const standsOn = (surface?: string, ship?: string): { you_stand_on?: string } => (surface ? { you_stand_on: name(surface, ship) } : {});

/** "on NAUVIS at 96, 135": the same in a line of turn text. */
export const placeOf = (surface: string | undefined, p?: { x: number; y: number }, ship?: string): string =>
  [surface ? `${platform(surface) ? 'aboard' : 'on'} ${name(surface, ship)}` : '', p ? `at ${Math.round(p.x)}, ${Math.round(p.y)}` : ''].filter(Boolean).join(' ');
