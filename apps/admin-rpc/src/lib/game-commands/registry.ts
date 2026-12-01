// A name/alias → command lookup. First registration of a key wins, so the
// built-ins (registered first) can never be shadowed by a custom command that
// somehow shares a key. `all()` returns each command once, in registration
// order, for `!help` and the admin catalog.

import type { GameCommand } from "./types.js";

export class GameCommandRegistry {
  private readonly byKey = new Map<string, GameCommand>();
  private readonly ordered: GameCommand[] = [];

  constructor(commands: readonly GameCommand[]) {
    for (const cmd of commands) {
      let claimed = false;
      for (const key of [cmd.name, ...cmd.aliases]) {
        if (this.byKey.has(key)) continue;
        this.byKey.set(key, cmd);
        claimed = true;
      }
      if (claimed) this.ordered.push(cmd);
    }
  }

  get(name: string): GameCommand | undefined {
    return this.byKey.get(name);
  }

  all(): readonly GameCommand[] {
    return this.ordered;
  }
}
