import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { awsSignInCommand, parseAwsProfileRegions, parseAwsSsoProfiles } from "./tools-status.js";

const CONFIG = [
  "[default]",
  "region = us-east-1",
  "[profile work-sso]",
  "sso_session = corp",
  "region = ap-southeast-2",
  "[profile keys]",
  "region=eu-west-1",
  "[sso-session corp]",
  "sso_start_url = https://example.awsapps.com/start",
  "region = us-west-2",
].join("\n");

describe("AWS config parsing for sign-in", () => {
  it("finds SSO profiles only (not the sso-session section itself)", () => {
    expect([...parseAwsSsoProfiles(CONFIG)]).toEqual(["work-sso"]);
  });
  it("reads each profile's region, skipping non-profile sections", () => {
    expect(parseAwsProfileRegions(CONFIG)).toEqual({ default: "us-east-1", "work-sso": "ap-southeast-2", keys: "eu-west-1" });
  });
});

describe("awsSignInCommand", () => {
  const dirs: string[] = [];
  function dir(): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "vs-aws-signin-"));
    dirs.push(d);
    return d;
  }
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  function setup(): NodeJS.ProcessEnv {
    const bin = dir();
    // Mode 755: outside Windows a program is only found on PATH when it is executable.
    fs.writeFileSync(path.join(bin, "aws"), "", { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "aws.exe"), "", { mode: 0o755 });
    const file = path.join(dir(), "config");
    fs.writeFileSync(file, "[profile x]\nsso_session = s\n[profile y]\nregion = us-east-1\n");
    return { PATH: bin, PATHEXT: ".EXE;.CMD;.BAT", AWS_CONFIG_FILE: file };
  }

  it("uses aws sso login for an SSO profile", () => {
    const cmd = awsSignInCommand(setup(), "x");
    expect(cmd?.args).toEqual(["sso", "login", "--profile", "x"]);
    expect(path.basename(cmd!.binary).toLowerCase()).toMatch(/^aws/);
    // Only a binary and its args: nothing marks a command as show-but-do-not-run.
    expect(Object.keys(cmd!).sort()).toEqual(["args", "binary"]);
  });

  it("uses aws configure for a profile without SSO", () => {
    const cmd = awsSignInCommand(setup(), "y");
    expect(cmd?.args).toEqual(["configure", "--profile", "y"]);
    expect(Object.keys(cmd!).sort()).toEqual(["args", "binary"]);
  });

  it("uses aws login (the browser sign-in) for a profile without SSO when asked", () => {
    expect(awsSignInCommand(setup(), "y", { browserLogin: true })?.args).toEqual(["login", "--profile", "y"]);
    expect(awsSignInCommand(setup(), undefined, { browserLogin: true })?.args).toEqual(["login"]);
  });

  it("keeps aws sso login for an SSO profile even when the browser sign-in is asked for", () => {
    expect(awsSignInCommand(setup(), "x", { browserLogin: true })?.args).toEqual(["sso", "login", "--profile", "x"]);
  });

  it("returns undefined when the AWS CLI is not on PATH", () => {
    expect(awsSignInCommand({ PATH: dir(), PATHEXT: ".EXE;.CMD;.BAT" }, "x")).toBeUndefined();
  });
});
