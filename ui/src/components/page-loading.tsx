import { PageHeader } from "./page-header";

/**
 * A page on its way: its header at once, then a spinner centred in the
 * content area until the page's data is in. A route's `loading.tsx` renders
 * it, so a click on its link switches there right away instead of waiting
 * on the server.
 */
export function PageLoading({ title }: { title: string }) {
  return (
    <>
      <PageHeader title={title} />
      <div role="status" className="flex flex-1 items-center justify-center py-24">
        <span aria-hidden className="size-14 animate-spin rounded-full border-4 border-rule border-t-accent" />
        <span className="sr-only">Loading {title}…</span>
      </div>
    </>
  );
}
