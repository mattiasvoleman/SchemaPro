/**
 * A full load of `path`, in place of the current page. Nothing held in memory
 * follows along: no query cache, no Supabase client, no school.
 */
export function loadPage(path: string): void {
  window.location.replace(path);
}
