/**
 * The command that connects a Bridge to this app. Pure: the page address goes in, text comes out. The token is never
 * part of any command: torca asks for it with hidden input, or reads it from standard input in a script.
 */

export type ConnectCommand = {
  /** The address the Bridge should send to. */
  address: string;
  /** The page is open on this machine: the address is plain http to 127.0.0.1. */
  local: boolean;
  /** torca accepts this address (https, or plain http to its own machine). */
  reachable: boolean;
  command: string;
  scriptCommand: string;
};

const LOCAL_HTTP = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function connectCommand(origin: string): ConnectCommand {
  let address = origin;
  let local = false;
  try {
    const u = new URL(origin);
    if (u.protocol === "http:" && u.hostname === "localhost") address = `http://127.0.0.1${u.port ? `:${u.port}` : ""}`;
    local = LOCAL_HTTP.test(address);
  } catch {
    // not an address: keep it as given; it will not be reachable
  }
  return {
    address,
    local,
    reachable: local || /^https:\/\//.test(address),
    command: `torca web connect --url ${address} --token -`,
    scriptCommand: `printf '%s\\n' "$TOKEN" | torca web connect --url ${address} --token - --accept tickets --share tickets,logs`,
  };
}
