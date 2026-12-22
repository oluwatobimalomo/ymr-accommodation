import Link from "next/link";
import { ApartmentBrowser, type ApartmentListing } from "@/components/ApartmentBrowser";
import { AutoSubmitSelect } from "@/components/AutoSubmitSelect";
import { SavedBagNotice } from "@/components/SavedBagNotice";
import { ComingSoon } from "@/components/ComingSoon";
import { listActiveCategoriesForLodge, listActiveLodges } from "@/lib/booking/queries";
import { getDb } from "@/db/client";
import { sweepExpiredHolds } from "@/lib/booking/holds";
import { isPublicBookingEnabled } from "@/lib/public-booking";

export const dynamic = "force-dynamic";
export const metadata = { title: "Accommodation" };

export default async function AccommodationPage({ searchParams }: { searchParams: Promise<{ q?: string; sort?: string }> }) {
  if (!isPublicBookingEnabled()) return <ComingSoon />;
  const [{ q, sort }, lodges] = await Promise.all([searchParams, listActiveLodges()]);

  // Sweep once for the whole directory, then read each public lodge's live
  // inventory without repeating the same cleanup transaction for every lodge.
  if (lodges.length) await getDb().transaction((tx) => sweepExpiredHolds(tx));
  const listingsByLodge = await Promise.all(lodges.map(async (lodge) => ({
    lodge,
    apartments: await listActiveCategoriesForLodge(lodge.id, { sweepHolds: false }),
  })));
  const allApartments: ApartmentListing[] = listingsByLodge.flatMap(({ lodge, apartments }) => apartments
    .filter((apartment) => apartment.availableStock > 0)
    .map((apartment) => ({
      ...apartment,
      lodgeName: lodge.name,
      lodgeSlug: lodge.slug,
      lodgeAddress: lodge.address,
      proximityKm: lodge.proximityKm,
      lodgeHasFreeShuttle: lodge.hasFreeShuttle,
      lodgeFamilyGroupFriendly: lodge.familyGroupFriendly,
    })));

  const query = q?.trim().toLocaleLowerCase() ?? "";
  const apartments = allApartments
    .filter((apartment) => !query || `${apartment.name} ${apartment.lodgeName} ${apartment.lodgeAddress ?? ""}`.toLocaleLowerCase().includes(query))
    .sort((a, b) => {
      if (sort === "price-asc") return a.defaultPriceMinor - b.defaultPriceMinor || a.name.localeCompare(b.name);
      if (sort === "price-desc") return b.defaultPriceMinor - a.defaultPriceMinor || a.name.localeCompare(b.name);
      if (sort === "distance") return Number(a.proximityKm ?? Number.POSITIVE_INFINITY) - Number(b.proximityKm ?? Number.POSITIVE_INFINITY) || a.name.localeCompare(b.name);
      if (sort === "name-desc") return b.name.localeCompare(a.name) || String(a.lodgeName).localeCompare(String(b.lodgeName));
      return a.name.localeCompare(b.name) || String(a.lodgeName).localeCompare(String(b.lodgeName));
    });

  return (
    <div className="stack guest-experience-page guest-accommodation-page">
      <div className="page-intro guest-editorial-intro">
        <span className="eyebrow">Young Ministers Retreat · 2026</span>
        <h1>Find your place to stay.</h1>
        <p>Browse apartments with spaces available and choose the option that suits you.</p>
        <span className="guest-result-count">{apartments.length} available {apartments.length === 1 ? "apartment" : "apartments"}</span>
      </div>
      <SavedBagNotice />
      {allApartments.length > 0 && (
        <form method="get" className="directory-tools editorial-directory-tools" role="search">
          <div className="directory-search-group"><label className="directory-search"><span className="sr-only">Search apartments or lodges</span><input name="q" type="search" defaultValue={q} placeholder="Apartment, lodge, or location" /></label><button className="btn secondary" type="submit">Search</button></div>
          <label className="directory-sort"><span>Sort by</span><AutoSubmitSelect name="sort" defaultValue={sort ?? "name-asc"} options={[
            { value: "name-asc", label: "Name: A to Z" }, { value: "name-desc", label: "Name: Z to A" }, { value: "price-asc", label: "Price: lowest first" }, { value: "price-desc", label: "Price: highest first" }, { value: "distance", label: "Distance: nearest first" },
          ]} /></label>
        </form>
      )}
      {allApartments.length === 0 ? (
        <div className="apartment-filter-empty"><strong>No apartments have spaces available right now.</strong><span>Please check again later.</span></div>
      ) : apartments.length === 0 ? (
        <div className="apartment-filter-empty"><strong>No apartments match “{q}”.</strong><span>Try another name or location.</span><Link className="btn secondary" href="/accommodation">Clear search</Link></div>
      ) : (
        <section className="stack apartment-sections">
          <h2>Available Apartments</h2>
          <ApartmentBrowser apartments={apartments} />
        </section>
      )}
    </div>
  );
}
