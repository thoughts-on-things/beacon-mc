let colorEnabled =
  process.env.NO_COLOR == null &&
  process.env.TERM !== "dumb" &&
  process.stdout.isTTY;

function code(open: number, close: number) {
  return (value: string) => (colorEnabled ? `\u001b[${open}m${value}\u001b[${close}m` : value);
}

export const ansi = {
  bold: code(1, 22),
  dim: code(2, 22),
  green: code(32, 39),
  red: code(31, 39),
  yellow: code(33, 39),
  cyan: code(36, 39),
  gray: code(90, 39),
};

export function clearScreen() {
  if (colorEnabled) {
    process.stdout.write("\u001b[2J\u001b[H");
  }
}

export function setColorEnabled(enabled: boolean) {
  colorEnabled = enabled;
}

export function frame(title: string, lines: string[]) {
  const width = Math.max(title.length + 4, ...lines.map((line) => stripAnsi(line).length + 4));
  const top = `┌${"─".repeat(width - 2)}┐`;
  const bottom = `└${"─".repeat(width - 2)}┘`;
  const header = `│ ${ansi.bold(title)}${" ".repeat(width - title.length - 3)}│`;

  return [
    ansi.green(top),
    ansi.green(header),
    ansi.green(`├${"─".repeat(width - 2)}┤`),
    ...lines.map((line) => {
      const padding = width - stripAnsi(line).length - 3;
      return ansi.green("│") + ` ${line}${" ".repeat(padding)}` + ansi.green("│");
    }),
    ansi.green(bottom),
  ].join("\n");
}

function stripAnsi(value: string) {
  return value.replace(/\u001b\[[0-9;]*m/g, "");
}
