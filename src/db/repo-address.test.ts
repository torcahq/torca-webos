import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanAddress } from "./repo-address.ts";

test("an address is shown without a user name, password, query or fragment", () => {
  for (const [given, shown] of [
    ["https://github.com/acme/api.git", "https://github.com/acme/api.git"],
    ["https://user:tok3n@github.com/acme/api.git", "https://github.com/acme/api.git"],
    ["https://tok3n@github.com/acme/api.git", "https://github.com/acme/api.git"],
    ["https://git.example.org:3000/acme/api?token=tok3n#tok3n", "https://git.example.org:3000/acme/api"],
    ["ssh://git:tok3n@git.example.org:22/acme/api", "ssh://git.example.org:22/acme/api"],
    ["git@github.com:acme/api.git", "git@github.com:acme/api.git"],
    ["tok3n@github.com:acme/api.git", "git@github.com:acme/api.git"],
  ]) assert.equal(cleanAddress(given), shown);
});

test("a path on a machine, or what is no address, is not shown", () => {
  for (const given of ["/srv/git/api.git", "../api", "C:\\src\\api", "C:/src/api", "file:///home/me/api", "user:tok3n@github.com:acme/api", "https://", "", null, 3]) assert.equal(cleanAddress(given), null, String(given));
});
