/* A small GitHub REST helper shared by the refresh pacer and the feed
   watch. `raw` returns the response text (for job logs and file bodies). */
export function makeGh(repo, token) {
  return async function gh(path, init = {}) {
    const { raw, ...rest } = init;
    const res = await fetch("https://api.github.com/repos/" + repo + path, {
      ...rest,
      headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28", ...(rest.headers || {}) }
    });
    if (!res.ok) {
      const err = new Error((rest.method || "GET") + " " + path + " → " + res.status + " " + await res.text());
      err.status = res.status;
      throw err;
    }
    if (raw) return res.text();
    return res.status === 204 ? null : res.json().catch(() => null);
  };
}
