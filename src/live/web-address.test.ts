import assert from "node:assert/strict";
import { test } from "node:test";

import { serverPort } from "../auth/address.ts";
import { sameAddress, tunnelCommand } from "./web-address.ts";

test("the same address is the same", () => {
  assert.equal(sameAddress("http://localhost:3310", "http://localhost:3310"), true);
  assert.equal(sameAddress("https://torca.example.com", "https://torca.example.com"), true);
});
test("a trailing slash and the case of the host do not matter", () => {
  assert.equal(sameAddress("http://localhost:3310/", "http://localhost:3310"), true);
  assert.equal(sameAddress("https://Torca.Example.com", "https://torca.example.com/"), true);
});
test("another port differs", () => {
  assert.equal(sameAddress("http://localhost:3310", "http://localhost:3311"), false);
});
test("localhost and 127.0.0.1 differ", () => {
  assert.equal(sameAddress("http://localhost:3310", "http://127.0.0.1:3310"), false);
});
test("http and https differ", () => {
  assert.equal(sameAddress("http://torca.example.com", "https://torca.example.com"), false);
});
test("the default port is the same as none", () => {
  assert.equal(sameAddress("https://torca.example.com", "https://torca.example.com:443"), true);
});
test("text that is not an address is compared as text", () => {
  assert.equal(sameAddress("nonsense", "nonsense/"), true);
  assert.equal(sameAddress("nonsense", "http://localhost:3310"), false);
});
test("the tunnel uses the port of the server, whatever port the browser used", () => {
  assert.equal(tunnelCommand(serverPort({ TORCA_WEB_PORT: "4000", PORT: "3310" })), "ssh -L 4000:localhost:4000 your-server");
  assert.equal(serverPort({ PORT: "3311" }), "3311");
  assert.equal(serverPort({}), "3310");
});
