export default function LoadingAccommodation() {
  return <div className="stack guest-experience-page" role="status" aria-busy="true"><span className="sr-only">Loading accommodation…</span><div className="skeleton skeleton-title" aria-hidden="true" /><div className="grid accommodation-listing-grid" aria-hidden="true">{[0, 1, 2].map((item) => <div key={item} className="skeleton skeleton-card" />)}</div></div>;
}
