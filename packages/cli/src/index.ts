#!/usr/bin/env node
import { main } from "./cli.js";
import { ansi } from "./ansi.js";

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    console.error(`${ansi.red("beacon failed:")} ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
