# @thoughts-on-things/beacon-ui

The "Overworld" design system shared by every [Beacon](https://beacon-mc.io)
surface: Radix-based React primitives, design tokens for Tailwind CSS v4, the
pixel globe and the Open Graph image renderer.

```sh
pnpm add @thoughts-on-things/beacon-ui react react-dom
```

Import the theme once, after Tailwind. It also tells Tailwind to scan this
package for the classes its components use:

```css
@import "tailwindcss";
@import "@thoughts-on-things/beacon-ui/theme.css";
```

```tsx
import { Button, Card } from "@thoughts-on-things/beacon-ui";
import { LiveEarth } from "@thoughts-on-things/beacon-ui/globe";
```

| Entry point | Contents |
| --- | --- |
| `.` | Primitives: buttons, cards, dialogs, fields, tables, tabs and more |
| `./globe` | The pixel-art globe |
| `./globe/earth-geometry` | Country geometry behind the globe |
| `./og` | Open Graph image rendering |
| `./theme.css` | Tokens, base layer and utilities |

The design system is dark mode only. Versioned with Beacon releases. Source
and issues:
[thoughts-on-things/beacon-mc](https://github.com/thoughts-on-things/beacon-mc/tree/main/packages/ui).
