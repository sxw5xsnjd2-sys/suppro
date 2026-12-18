import { useCallback, useEffect, useRef, useState } from "react";
import { fetchUsernameAvailability } from "@/features/stacks/publicProfileApi";
import { getUsernameError } from "@/features/stacks/stackPolicy";

// Long enough that a check isn't sent for every letter typed.
export const USERNAME_CHECK_DELAY_MS = 450;
// An answer slower than this stops being useful; the claim still decides.
const USERNAME_CHECK_TIMEOUT_MS = 5000;
// PostgREST's "no such function": this server doesn't have the check yet.
const MISSING_FUNCTION_CODE = "PGRST202";

export const USERNAME_STATUS = Object.freeze({
  INVALID: "invalid", // breaks a username rule; never sent to the server
  CHECKING: "checking",
  AVAILABLE: "available",
  UNAVAILABLE: "unavailable",
  UNKNOWN: "unknown", // offline, asked too often, or no check on the server
});

async function askServer(username, onMissing) {
  let timer;
  try {
    const answer = await Promise.race([
      fetchUsernameAvailability(username),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), USERNAME_CHECK_TIMEOUT_MS);
      }),
    ]);
    if (answer === null) return USERNAME_STATUS.UNKNOWN;
    return answer ? USERNAME_STATUS.AVAILABLE : USERNAME_STATUS.UNAVAILABLE;
  } catch (error) {
    if (error?.code === MISSING_FUNCTION_CODE) onMissing();
    return USERNAME_STATUS.UNKNOWN;
  } finally {
    clearTimeout(timer);
  }
}

// Says whether the username being typed could be claimed. Checks wait for a
// pause in typing, each name is asked about once, and an answer for an
// earlier name is never shown against the current one. username must already
// be normalized.
export function useUsernameAvailability(username, { enabled = true } = {}) {
  const [result, setResult] = useState({ username: null, status: null });
  const answers = useRef(new Map());
  const inFlight = useRef(new Map());
  const serverHasCheck = useRef(true);
  const latestName = useRef(username);
  const isValid = !getUsernameError(username);

  useEffect(() => {
    latestName.current = username;
  }, [username]);

  const check = useCallback((name) => {
    const known = answers.current.get(name);
    if (known) {
      setResult({ username: name, status: known });
      return Promise.resolve(known);
    }
    const show = (status) => {
      // A slow answer for an earlier name mustn't replace the current one's.
      if (latestName.current === name) setResult({ username: name, status });
    };
    if (!serverHasCheck.current) {
      show(USERNAME_STATUS.UNKNOWN);
      return Promise.resolve(USERNAME_STATUS.UNKNOWN);
    }
    const running = inFlight.current.get(name);
    if (running) return running;

    show(USERNAME_STATUS.CHECKING);
    const request = askServer(name, () => {
      serverHasCheck.current = false;
    }).then((status) => {
      inFlight.current.delete(name);
      // A claim may have settled it while this was on its way.
      const settled = answers.current.get(name) ?? status;
      if (settled !== USERNAME_STATUS.UNKNOWN) answers.current.set(name, settled);
      show(settled);
      return settled;
    });
    inFlight.current.set(name, request);
    return request;
  }, []);

  useEffect(() => {
    if (!enabled || !isValid) return undefined;
    if (answers.current.has(username)) {
      check(username);
      return undefined;
    }
    const timer = setTimeout(() => check(username), USERNAME_CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [check, enabled, isValid, username]);

  // The server refused the claim, whatever an earlier check said.
  const markUnavailable = useCallback((name) => {
    answers.current.set(name, USERNAME_STATUS.UNAVAILABLE);
    setResult({ username: name, status: USERNAME_STATUS.UNAVAILABLE });
  }, []);

  let status = USERNAME_STATUS.CHECKING;
  if (!isValid) status = USERNAME_STATUS.INVALID;
  else if (result.username === username) status = result.status;

  return { status, check, markUnavailable };
}
