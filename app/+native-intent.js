const SHARED_PROFILE_PATTERN =
  /^(?:(?:www\.)?suppro\.co\.uk\/)?people\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function getNormalizedRoutePath(path) {
  const nextPath = String(path ?? "");

  if (!nextPath) {
    return "";
  }

  if (!nextPath.includes("://")) {
    return nextPath
      .split(/[?#]/, 1)[0]
      .replace(/^\/+/, "")
      .replace(/\/+$/, "");
  }

  const url = new URL(nextPath, "suppro://app.home");
  const nestedUrl = url.searchParams.get("url");

  if (nestedUrl) {
    return getNormalizedRoutePath(decodeURIComponent(nestedUrl));
  }

  return `${url.hostname}${url.pathname}`
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

export function redirectSystemPath({ path }) {
  try {
    const normalizedRoutePath = getNormalizedRoutePath(path);

    // Android auth sessions emit the callback as a deep-link navigation event too.
    if (
      normalizedRoutePath === "auth/callback" ||
      normalizedRoutePath === "callback"
    ) {
      return "/login";
    }

    // A shared Stack: suppro://people/<id> or https://www.suppro.co.uk/people/<id>.
    // Only the id is kept, and only if it looks like one.
    if (/^([^/]+\.[^/]+\/)?people\/[^/]/i.test(normalizedRoutePath)) {
      const publicId = normalizedRoutePath.match(SHARED_PROFILE_PATTERN)?.[1];
      return publicId ? `/people/${publicId.toLowerCase()}` : "/people";
    }

    return path ?? "/";
  } catch {
    return "/login";
  }
}
