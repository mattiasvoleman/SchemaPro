import { describe, expect, it } from "vitest";
import { readPasswordLink } from "./password-link";

const claims = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = (value: object) => `header.${claims(value)}.signature`;

describe("readPasswordLink", () => {
  it("reads the session a standard template's link carries after the #, and the address its token names", () => {
    const access = token({ email: "åsa.öberg@skola.example" });
    expect(readPasswordLink(`#access_token=${access}&refresh_token=r1&type=invite`, "")).toEqual({
      kind: "session",
      accessToken: access,
      refreshToken: "r1",
      email: "åsa.öberg@skola.example",
    });
  });

  it.each([["no address", token({ sub: "x" })], ["an address that is none", token({ email: 7 })], ["a sentence in the address's place", token({ email: "kontot är spärrat, ring skolan@" })], ["no token at all", "abc"]])(
    "names no address for a token with %s",
    (_, access) => {
      expect(readPasswordLink(`#access_token=${access}&refresh_token=r1`, "")).toMatchObject({ kind: "session", email: null });
    },
  );

  it("reads a token_hash of an invitation or a reset, and a code", () => {
    expect(readPasswordLink("", "?token_hash=h&type=invite")).toEqual({ kind: "tokenHash", tokenHash: "h", type: "invite" });
    expect(readPasswordLink("", "?token_hash=h&type=recovery")).toEqual({ kind: "tokenHash", tokenHash: "h", type: "recovery" });
    expect(readPasswordLink("", "?code=c")).toEqual({ kind: "code", code: "c" });
  });

  it("puts a refusal before anything else the address carries", () => {
    expect(readPasswordLink("#error_code=otp_expired", "?code=c")).toEqual({ kind: "refused", schoolAccount: false });
    expect(readPasswordLink("", "?error_description=sso_required")).toEqual({ kind: "refused", schoolAccount: true });
    expect(readPasswordLink("#error=access_denied&error_description=sso_required", "")).toEqual({ kind: "refused", schoolAccount: true });
  });

  it.each([
    ["", ""],
    ["#main", ""],
    ["#access_token=a", ""],
    ["#refresh_token=r", ""],
    ["", "?token_hash=h"],
    ["", "?token_hash=h&type=signup"],
    ["", "?type=recovery"],
  ])("reads no link in %j %j", (hash, search) => {
    expect(readPasswordLink(hash, search)).toEqual({ kind: "none" });
  });
});
