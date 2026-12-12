import { mock } from "bun:test";
import * as pilot from "../features/pilot/background/entry";

// Install the personal alias before any test can cache the store message handler.
mock.module("pilot-bg", () => pilot);
