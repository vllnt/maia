#!/usr/bin/env node

import process from "node:process";

import { processIo, runProcessMain } from "../../src/bootstrap/index.js";
import { runCli } from "../../src/index.js";

runProcessMain(runCli(process.argv.slice(2), "0.0.0", processIo()));
