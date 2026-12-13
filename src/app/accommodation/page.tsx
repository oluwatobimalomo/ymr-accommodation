import Link from "next/link";
import { LodgeImagePreview } from "@/components/LodgeImagePreview";
import { AutoSubmitSelect } from "@/components/AutoSubmitSelect";
import { listActiveLodges } from "@/lib/booking/queries";
import { formatNaira } from "@/lib/format-currency";
import { SavedBagNotice } from "@/components/SavedBagNotice";
import { ComingSoon } from "@/components/ComingSoon";
import { isPublicBookingEnabled } from "@/lib/public-booking";
import { BusFront, UsersRound } from "lucide-react";

export const dynamic = "force-dynamic";
export const metadata = { title: "Accommodation" };

export default async function AccommodationPage({ searchParams }: { searchParams: Promise<{ q?: string; sort?: string }> }) {
  if (!isPublicBookingEnabled()) return <ComingSoon />;
  const [{ q, sort }, allLodges] = await Promise.all([searchParams, listActiveLodges()]);
  const query = q?.trim().toLocaleLowerCase() ?? "";
  const lodges = allLodges
    .filter((lodge) => !query || `${lodge.name} ${lodge.description} ${lodge.address}`.toLocaleLowerCase().includes(query))
    .sort((a, b) => {
      if (sort === "price-asc" || sort === "price-desc") {
        if (a.minimumPriceMinor === null) return b.minimumPriceMinor === null ? a.name.localeCompare(b.name) : 1;
        if (b.minimumPriceMinor === null) return -1;
        return (sort === "price-asc" ? 1 : -1) * (a.minimumPriceMinor - b.minimumPriceMinor) || a.name.localeCompare(b.name);
      }
      if (sort === "distance") return Number(a.proximityKm ?? Number.POSITIVE_INFINITY) - Number(b.proximityKm ?? Number.POSITIVE_INFINITY) || a.name.localeCompare(b.name);
      if (sort === "name-desc") return b.name.localeCompare(a.name);
      return a.name.localeCompare(b.name);
    });
  return (
    <div className="stack guest-experience-page guest-accommodation-page">
      <div className="page-intro guest-editorial-intro">
        <span className="eyebrow">Young Ministers Retreat · 2026</span>
        <h1>Find your place to stay.</h1>
        <p>Explore lodges near the Old Auditorium and choose the apartment that suits you.</p>
        <span className="guest-result-count">{lodges.length} {lodges.length === 1 ? "place" : "places"} to explore</span>
      </div>
      <SavedBagNotice />
      {allLodges.length > 0 && (
        <form method="get" className="directory-tools editorial-directory-tools" role="search">
          <div className="directory-search-group"><label className="directory-search"><span className="sr-only">Search accommodations</span><input name="q" type="search" defaultValue={q} placeholder="Lodge or location" /></label><button className="btn secondary" type="submit">Search</button></div>
          <label className="directory-sort"><span>Sort by</span><AutoSubmitSelect name="sort" defaultValue={sort ?? "name-asc"} options={[
            { value: "name-asc", label: "Name: A to Z" }, { value: "name-desc", label: "Name: Z to A" }, { value: "price-asc", label: "Price: lowest first" }, { value: "price-desc", label: "Price: highest first" }, { value: "distance", label: "Distance: nearest first" },
          ]} /></label>
        </form>
      )}
      {allLodges.length === 0 ? (
        <p>Accommodation options will appear here once booking opens.</p>
      ) : lodges.length === 0 ? (
        <div className="apartment-filter-empty"><strong>No lodges match “{q}”.</strong><span>Try another name or location.</span><Link className="btn secondary" href="/accommodation">Clear search</Link></div>
      ) : (
        <div className="grid accommodation-listing-grid lodge-grid">
          {lodges.map((lodge) => (
            <Link key={lodge.id} href={`/accommodation/${lodge.slug}`} className="listing-card guest-lodge-card">
              <LodgeImagePreview lodgeId={lodge.id} images={lodge.imageRefs} alt={lodge.name} />
              {(lodge.hasFreeShuttle || lodge.familyGroupFriendly) && <div className="lodge-card-badges">
                {lodge.hasFreeShuttle && <span className="lodge-shuttle-badge"><BusFront size={16} aria-hidden="true" />Free Shuttle</span>}
                {lodge.familyGroupFriendly && <span className="lodge-family-badge"><UsersRound size={16} aria-hidden="true" />Families &amp; Groups</span>}
              </div>}
              <div className="listing-body">
                <h3>{lodge.name}</h3>
                <p className="listing-meta">{lodge.description || lodge.address || "See available rooms"}</p>
                <div className="lodge-comparison-meta" aria-label="Lodge details">
                  {lodge.proximityKm !== null && lodge.proximityKm !== undefined && <span>{Number(lodge.proximityKm).toFixed(2)} km from Old Auditorium</span>}
                  {lodge.privateTypes > 0 && lodge.sharedTypes > 0 && <span>Private and Shared Available</span>}
                  {lodge.privateTypes > 0 && lodge.sharedTypes === 0 && <span>Private Apartments Only</span>}
                  {lodge.sharedTypes > 0 && lodge.privateTypes === 0 && <span>Shared Apartments Only</span>}
                </div>
                {lodge.minimumPriceMinor !== null && <p className="listing-price">From {formatNaira(lodge.minimumPriceMinor)} <span className="price-unit">per {lodge.minimumPricingModel === "PER_PERSON" ? "guest" : "apartment"} for the stay · lowest listed rate</span></p>}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
