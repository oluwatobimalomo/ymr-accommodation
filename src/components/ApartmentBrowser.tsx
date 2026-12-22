"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Badge } from "@/components/Badge";
import { ImageCarousel } from "@/components/ImageCarousel";
import { formatNaira } from "@/lib/format-currency";
import { formatStayRange } from "@/lib/format-date";
import { BusFront, UsersRound } from "lucide-react";

export interface ApartmentListing {
  id: string;
  name: string;
  mode: "PRIVATE" | "SHARED";
  pricingModel: "PER_UNIT" | "PER_PERSON";
  defaultPriceMinor: number;
  genderRestriction: "ANY" | "MALE" | "FEMALE";
  customerSelectsBedspace: boolean;
  checkInDate: string | null;
  checkOutDate: string | null;
  images: string[];
  image?: string;
  facilities: string[];
  overviewFacilities: string[];
  bedTypes: string[];
  bedSizes: string[];
  bedSpecifications: string[];
  bedspaceOptions: Array<{ id: string; roomName: string; floorName: string | null; letter: string; genderRestriction: string; status: "AVAILABLE" | "OCCUPIED" | "HELD" | "BLOCKED" | "MAINTENANCE" | "RETIRED" }>;
  availableStock: number;
  totalStock: number;
  minOrderQuantity: number;
  maxOrderQuantity: number | null;
  lodgeName?: string;
  lodgeSlug?: string;
  lodgeAddress?: string | null;
  proximityKm?: number | string | null;
  lodgeHasFreeShuttle?: boolean;
  lodgeFamilyGroupFriendly?: boolean;
}

interface CartItem { categoryId: string; name: string; priceMinor: number; pricingModel: string; mode: "PRIVATE" | "SHARED"; customerSelectsBedspace?: boolean; quantity: number; availableStock?: number; maxOrderQuantity?: number | null; bedspaceIds?: string[]; bedspaceLabels?: Array<{ letter: string; roomName: string; floorName?: string | null }>; lodgeName?: string; lodgeSlug?: string; stay?: string; }
interface Guest { name: string; gender: "" | "MALE" | "FEMALE"; }
type ApartmentFilter = "ALL" | "PRIVATE" | "SHARED" | "AVAILABLE";
const BAG_KEY = "ymr-accommodation-bag-v1";

export function ApartmentBrowser({ apartments, lodgeName, lodgeSlug, privateLodgeAccess }: { apartments: ApartmentListing[]; lodgeName?: string; lodgeSlug?: string; privateLodgeAccess?: { token: string; email: string } }) {
  const searchParams = useSearchParams();
  const shouldOpenBag = searchParams.has("openBag");
  const [liveApartments, setLiveApartments] = useState(apartments);
  const liveApartmentsRef = useRef(liveApartments);
  liveApartmentsRef.current = liveApartments;
  const [selected, setSelected] = useState<ApartmentListing | null>(null);
  const [selectedBeds, setSelectedBeds] = useState<Record<string, string[]>>({});
  const [bag, setBag] = useState<CartItem[]>([]);
  const [bagReady, setBagReady] = useState(false);
  const [apartmentFilter, setApartmentFilter] = useState<ApartmentFilter>("ALL");
  const [bagOpen, setBagOpen] = useState(false);
  const [checkout, setCheckout] = useState(false);
  const [bookerName, setBookerName] = useState("");
  const [bookerPhone, setBookerPhone] = useState("");
  const [bookerEmail, setBookerEmail] = useState("");
  const [couponCode, setCouponCode] = useState("");
  const [couponQuote, setCouponQuote] = useState<{ code: string; subtotalMinor: number; discountMinor: number; amountMinor: number; requestKey: string } | null>(null);
  const [applyingCoupon, setApplyingCoupon] = useState(false);
  const [couponError, setCouponError] = useState("");
  const [giftBooking, setGiftBooking] = useState(false);
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [guestsByCategory, setGuestsByCategory] = useState<Record<string, Guest[]>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bagDrawerRef = useRef<HTMLElement>(null);
  const bagStorageKey = privateLodgeAccess ? `${BAG_KEY}:private-lodge:${privateLodgeAccess.token}` : BAG_KEY;
  useEffect(() => {
    if (privateLodgeAccess) return;
    const sharedCategoryIds = apartments
      .filter((apartment) => apartment.mode === "SHARED" && apartment.customerSelectsBedspace)
      .map((apartment) => apartment.id);
    if (sharedCategoryIds.length === 0) return;
    let active = true;
    let refreshing = false;
    const refreshAvailability = async () => {
      if (refreshing || document.visibilityState === "hidden") return;
      refreshing = true;
      try {
        const response = await fetch("/api/booking/availability", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ categoryIds: sharedCategoryIds }),
        });
        if (!response.ok) return;
        const result = await response.json() as { availability?: Record<string, Array<{ id: string; status: ApartmentListing["bedspaceOptions"][number]["status"] }>> };
        const refreshed = liveApartmentsRef.current.map((apartment) => {
          const bedspaces = result.availability?.[apartment.id];
          if (!bedspaces) return apartment;
          const statuses = new Map(bedspaces.map((bedspace) => [bedspace.id, bedspace.status]));
          const bedspaceOptions = apartment.bedspaceOptions.map((option) => ({ ...option, status: statuses.get(option.id) ?? option.status }));
          return { ...apartment, bedspaceOptions, availableStock: bedspaceOptions.filter((option) => option.status === "AVAILABLE").length };
        });
        if (!active) return;
        setLiveApartments(refreshed);
        setSelected((current) => current ? refreshed.find((apartment) => apartment.id === current.id) ?? current : null);
      } catch { /* Checkout performs an authoritative availability check. */ }
      finally { refreshing = false; }
    };
    const interval = window.setInterval(() => void refreshAvailability(), 60_000);
    window.addEventListener("focus", refreshAvailability);
    const onVisibilityChange = () => { if (document.visibilityState === "visible") void refreshAvailability(); };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => { active = false; window.clearInterval(interval); window.removeEventListener("focus", refreshAvailability); document.removeEventListener("visibilitychange", onVisibilityChange); };
  }, [apartments, privateLodgeAccess]);
  const getGuests = (item: CartItem) => guestsByCategory[item.categoryId] ?? Array.from({ length: item.quantity || item.bedspaceIds?.length || 1 }, () => ({ name: bookerName, gender: "" as const }));
  const itemAmount = (item: CartItem) => item.priceMinor * item.quantity;
  const total = useMemo(() => bag.reduce((sum, item) => sum + itemAmount(item), 0), [bag, guestsByCategory]);
  const couponRequestKey = JSON.stringify([couponCode.trim().toUpperCase(), bookerEmail.trim().toLowerCase(), bookerPhone.replace(/\D/g, ""), bag.map(({ categoryId, quantity }) => [categoryId, quantity]).sort(([a], [b]) => String(a).localeCompare(String(b)))]);
  const activeCoupon = couponQuote?.requestKey === couponRequestKey ? couponQuote : null;
  const needsBedspaceSelection = selected?.mode === "SHARED" && selected.customerSelectsBedspace;
  const selectedBagBedspaces = new Set(bag.flatMap((item) => item.bedspaceIds ?? []));
  const selectedBedspaceOptions = selected?.bedspaceOptions.map((option) => selectedBagBedspaces.has(option.id) ? { ...option, status: "HELD" as const } : option) ?? [];
  const filterOptions: Array<{ key: ApartmentFilter; label: string; count: number }> = [
    { key: "ALL", label: "All Apartments", count: liveApartments.length },
    { key: "PRIVATE", label: "Private", count: liveApartments.filter((apartment) => apartment.mode === "PRIVATE").length },
    { key: "SHARED", label: "Shared", count: liveApartments.filter((apartment) => apartment.mode === "SHARED").length },
    { key: "AVAILABLE", label: "Available now", count: liveApartments.filter((apartment) => apartment.availableStock > 0).length },
  ];
  const visibleApartments = liveApartments.filter((apartment) => {
    if (apartmentFilter === "PRIVATE") return apartment.mode === "PRIVATE";
    if (apartmentFilter === "SHARED") return apartment.mode === "SHARED";
    if (apartmentFilter === "AVAILABLE") return apartment.availableStock > 0;
    return true;
  });
  const sameNameCount = (apartment: ApartmentListing) => liveApartments.filter((item) => item.mode === apartment.mode && item.lodgeName === apartment.lodgeName && item.name.trim().toLocaleLowerCase() === apartment.name.trim().toLocaleLowerCase()).length;
  const sameNamePosition = (apartment: ApartmentListing) => liveApartments.filter((item) => item.mode === apartment.mode && item.lodgeName === apartment.lodgeName && item.name.trim().toLocaleLowerCase() === apartment.name.trim().toLocaleLowerCase()).findIndex((item) => item.id === apartment.id) + 1;

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(bagStorageKey) ?? "[]") as Array<Partial<CartItem> & Pick<CartItem, "categoryId" | "name" | "priceMinor" | "pricingModel" | "mode">>;
      setBag(saved.map((item) => {
        const listing = apartments.find((apartment) => apartment.id === item.categoryId);
        const storedLabels = item.bedspaceLabels ?? item.bedspaceIds?.map((id) => {
          const option = listing?.bedspaceOptions.find((bedspace) => bedspace.id === id);
          return option ? { letter: option.letter, roomName: option.roomName, floorName: option.floorName } : undefined;
        }).filter((label): label is { letter: string; roomName: string; floorName: string | null } => label !== undefined);
        return { ...item, lodgeName: item.lodgeName ?? (listing ? lodgeName : undefined), lodgeSlug: item.lodgeSlug ?? (listing ? lodgeSlug : undefined), bedspaceLabels: storedLabels, quantity: item.quantity ?? (item.bedspaceIds?.length || 1) };
      }) as CartItem[]);
    } catch { setBag([]); }
    setBagReady(true);
  }, [bagStorageKey]);
  useEffect(() => { if (bagReady) try { localStorage.setItem(bagStorageKey, JSON.stringify(bag)); if (!privateLodgeAccess) window.dispatchEvent(new Event("ymr-bag-updated")); } catch { /* The bag still works for this page view. */ } }, [bag, bagReady, bagStorageKey, privateLodgeAccess]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (selected && !dialog.open) dialog.showModal();
    if (!selected && dialog.open) dialog.close();
  }, [selected]);
  useEffect(() => {
    if (!bagOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    bagDrawerRef.current?.focus();
    const handleKeys = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeBag(); return; }
      if (event.key !== "Tab" || !bagDrawerRef.current) return;
      const focusable = [...bagDrawerRef.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')];
      if (!focusable.length) { event.preventDefault(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", handleKeys);
    return () => {
      document.removeEventListener("keydown", handleKeys);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [bagOpen]);
  useEffect(() => {
    const openBag = () => { setCheckout(false); setBagOpen(true); };
    window.addEventListener("ymr-open-bag", openBag);
    return () => window.removeEventListener("ymr-open-bag", openBag);
  }, []);
  useEffect(() => {
    if (!bagReady || !shouldOpenBag) return;
    setCheckout(false);
    setBagOpen(true);
  }, [bagReady, shouldOpenBag]);

  function addToBag(apartment: ApartmentListing) {
    const bedspaceIds = selectedBeds[apartment.id] ?? [];
    const alreadyInBag = new Set(bag.flatMap((item) => item.categoryId === apartment.id ? item.bedspaceIds ?? [] : []));
    if (bedspaceIds.some((id) => alreadyInBag.has(id))) {
      setError("A bedspace in your selection is already in your bag. Remove the duplicate or choose another available bedspace.");
      return;
    }
    if (bedspaceIds.some((id) => apartment.bedspaceOptions.find((option) => option.id === id)?.status !== "AVAILABLE")) {
      setError("One of your selected bedspaces is no longer available. Choose another available bedspace.");
      return;
    }
    if (apartment.mode === "SHARED" && apartment.customerSelectsBedspace && bedspaceIds.length === 0) {
      setError("Choose at least one available bedspace to add this apartment to your bag.");
      return;
    }
    const currentQuantity = bag.find((item) => item.categoryId === apartment.id)?.quantity ?? 0;
    const adding = apartment.mode === "SHARED" ? bedspaceIds.length || 1 : 1;
    const cap = Math.min(apartment.availableStock, apartment.maxOrderQuantity ?? Number.POSITIVE_INFINITY);
    if (currentQuantity + adding > cap) { setError(cap === 0 ? "No units are currently available in this apartment." : `You can add up to ${cap} unit${cap === 1 ? "" : "s"} of this apartment.`); return; }
    if (currentQuantity + adding < apartment.minOrderQuantity && apartment.mode === "SHARED") { setError(`Choose at least ${apartment.minOrderQuantity} bedspaces to add this apartment.`); return; }
    setError("");
    setSelectedBeds((current) => ({ ...current, [apartment.id]: [] }));
    const selectedBedspaces = bedspaceIds.map((id) => apartment.bedspaceOptions.find((option) => option.id === id)).filter((option) => option !== undefined).map((option) => ({ letter: option.letter, roomName: option.roomName, floorName: option.floorName }));
    setBag((current) => {
      const existing = current.find((item) => item.categoryId === apartment.id);
      if (existing) return current.map((item) => item.categoryId !== apartment.id ? item : item.mode === "SHARED" && apartment.customerSelectsBedspace
        ? { ...item, quantity: item.quantity + bedspaceIds.length, bedspaceIds: [...(item.bedspaceIds ?? []), ...bedspaceIds], bedspaceLabels: [...(item.bedspaceLabels ?? []), ...selectedBedspaces] }
        : { ...item, quantity: item.quantity + 1 });
      return [...current, {
      categoryId: apartment.id, name: apartment.name, priceMinor: apartment.defaultPriceMinor,
      pricingModel: apartment.pricingModel, mode: apartment.mode, customerSelectsBedspace: apartment.customerSelectsBedspace, quantity: apartment.mode === "SHARED" ? bedspaceIds.length || 1 : 1, availableStock: apartment.availableStock, maxOrderQuantity: apartment.maxOrderQuantity,
      lodgeName: apartment.lodgeName ?? lodgeName, lodgeSlug: apartment.lodgeSlug ?? lodgeSlug, stay: formatStayRange(apartment.checkInDate, apartment.checkOutDate) ?? undefined,
      ...(bedspaceIds.length ? { bedspaceIds, bedspaceLabels: selectedBedspaces } : {}),
    }];
    });
    setSelected(null);
    setBagOpen(true);
  }

  function closeBag() {
    setBagOpen(false);
    setCheckout(false);
  }

  function updateGuests(categoryId: string, guests: Guest[]) {
    setGuestsByCategory((current) => ({ ...current, [categoryId]: guests }));
  }

  async function submitCheckout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (couponCode.trim() && !activeCoupon) { setCouponError("Apply the discount code before continuing to payment."); return; }
    setBusy(true); setError("");
    try {
      const items = bag.flatMap((item) => Array.from({ length: item.quantity }, (_, index) => ({
        categoryId: item.categoryId,
        occupants: [{ name: giftBooking ? recipientName : bookerName, phone: giftBooking ? recipientPhone : bookerPhone, email: giftBooking ? recipientEmail : bookerEmail, gender: item.mode === "PRIVATE" ? "UNSPECIFIED" as const : getGuests(item)[index]?.gender as "MALE" | "FEMALE", bedspaceId: item.bedspaceIds?.[index] }],
      })));
      const response = await fetch("/api/booking/create-cart", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bookerName, bookerPhone, bookerEmail, couponCode: activeCoupon?.code ?? "", items, ...(privateLodgeAccess ? { privateLodgeInviteToken: privateLodgeAccess.token, invitedBookerEmail: privateLodgeAccess.email } : {}), ...(giftBooking ? { giftRecipientName: recipientName, giftRecipientPhone: recipientPhone, giftRecipientEmail: recipientEmail } : {}) }) });
      const result = await response.json() as { error?: string; redirectUrl?: string };
      if (!response.ok) throw new Error(result.error ?? "We could not start checkout.");
      window.location.assign(result.redirectUrl!);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "We could not start checkout.");
      setBusy(false);
    }
  }

  async function applyCoupon() {
    setCouponError("");
    if (!couponCode.trim()) { setCouponError("Enter a discount code first."); return; }
    if (!bookerEmail.trim() || !bookerPhone.trim()) { setCouponError("Enter your email and phone number before applying the code."); return; }
    if (bag.length === 0) { setCouponError("Add an apartment to your bag first."); return; }
    setApplyingCoupon(true);
    try {
      const response = await fetch("/api/booking/apply-coupon", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: couponCode, email: bookerEmail, phone: bookerPhone, items: bag.map(({ categoryId, quantity }) => ({ categoryId, quantity })) }),
      });
      const result = await response.json() as { code?: string; subtotalMinor?: number; discountMinor?: number; amountMinor?: number; error?: string };
      if (!response.ok || !result.code || result.subtotalMinor === undefined || result.discountMinor === undefined || result.amountMinor === undefined) throw new Error(result.error ?? "We could not apply that discount code.");
      setCouponQuote({ code: result.code, subtotalMinor: result.subtotalMinor, discountMinor: result.discountMinor, amountMinor: result.amountMinor, requestKey: couponRequestKey });
    } catch (reason) {
      setCouponQuote(null);
      setCouponError(reason instanceof Error ? reason.message : "We could not apply that discount code.");
    } finally { setApplyingCoupon(false); }
  }

  return <>
    {liveApartments.length > 0 && <div className="apartment-browser-toolbar">
      <div className="apartment-browser-tools">
        <button type="button" className="btn secondary bag-toggle" onClick={() => setBagOpen(true)} aria-label={`Open bag, ${bag.reduce((sum, item) => sum + item.quantity, 0)} items`}>
          <span aria-hidden="true">▱</span> Bag <span className="bag-count">{bag.reduce((sum, item) => sum + item.quantity, 0)}</span>
        </button>
      </div>
      <div className="apartment-filter-row" role="group" aria-label="Filter apartments">
        {filterOptions.map((option) => <button key={option.key} type="button" className="apartment-filter-chip" aria-pressed={apartmentFilter === option.key} disabled={option.count === 0 && option.key !== "ALL"} onClick={() => setApartmentFilter(option.key)}>
          <span>{option.label}</span><span className="apartment-filter-count" aria-hidden="true">{option.count}</span>
        </button>)}
      </div>
    </div>}
    <div className="grid accommodation-listing-grid">
      {visibleApartments.map((apartment) => {
        const overview = apartment.overviewFacilities.length ? apartment.overviewFacilities : apartment.facilities;
        const available = apartment.availableStock > 0;
        return <article key={apartment.id} className="listing-card apartment-listing-card">
          <div className="apartment-photo-button" onClick={(event) => { if (!(event.target as HTMLElement).closest("button")) setSelected(apartment); }}>
            <ImageCarousel images={apartment.images.length ? apartment.images : apartment.image ? [apartment.image] : []} alt={apartment.name} />
          </div>
          <div className="listing-body">
            <div className="apartment-card-heading"><h3>{apartment.name}</h3><Badge tone="brand">{apartment.mode === "PRIVATE" ? "Private" : "Shared"}</Badge></div>
            {apartment.lodgeName && <p className="listing-meta apartment-listing-lodge">{apartment.lodgeName}{apartment.lodgeAddress ? ` · ${apartment.lodgeAddress}` : ""}</p>}
            {(apartment.proximityKm != null || apartment.lodgeHasFreeShuttle || apartment.lodgeFamilyGroupFriendly) && <div className="lodge-comparison-meta apartment-lodge-features" aria-label="Lodge details">
              {apartment.proximityKm != null && <span>{Number(apartment.proximityKm).toFixed(2)} km from Old Auditorium</span>}
              {apartment.lodgeHasFreeShuttle && <span><BusFront size={15} aria-hidden="true" />Free Shuttle</span>}
              {apartment.lodgeFamilyGroupFriendly && <span><UsersRound size={15} aria-hidden="true" />Families &amp; Groups</span>}
            </div>}
            {sameNameCount(apartment) > 1 && <p className="apartment-listing-identity">Option {sameNamePosition(apartment)} of {sameNameCount(apartment)} · Compare amenities, dates and availability below.</p>}
            <div className="apartment-card-tags">
              {apartment.genderRestriction !== "ANY" && <Badge tone="navy">{apartment.genderRestriction === "MALE" ? "Male only" : "Female only"}</Badge>}
              {sharedCapacityLabel(apartment) && <Badge>{sharedCapacityLabel(apartment)}</Badge>}
              <span className={`apartment-availability ${available ? "is-available" : "is-sold-out"}`}><span aria-hidden="true" />{availabilityLabel(apartment.availableStock, apartment.mode)}</span>
            </div>
            {overview.length > 0 && <ul className="listing-meta overview-amenities" aria-label="Selected amenities">{overview.slice(0, 3).map((amenity) => <li key={amenity}>{expandAmenity(amenity)}</li>)}{overview.length > 3 && <li className="amenity-more">+{overview.length - 3} more</li>}</ul>}
            {(apartment.bedTypes.length > 0 || apartment.bedSizes.length > 0 || apartment.bedSpecifications.length > 0) && <p className="listing-meta"><strong>{[...apartment.bedTypes, ...apartment.bedSpecifications.filter((spec) => /single|double|bunk/i.test(spec))].filter((v, i, a) => a.indexOf(v) === i).join(", ") || "Beds"}</strong>{apartment.bedSizes.length > 0 ? ` · ${apartment.bedSizes.join(", ")}` : apartment.bedSpecifications.filter((spec) => /\d+x\d+/i.test(spec)).join(", ")}</p>}
            {formatStayRange(apartment.checkInDate, apartment.checkOutDate) && <p className="stay-date-line">{formatStayRange(apartment.checkInDate, apartment.checkOutDate)}</p>}
            <div className="apartment-card-bottom"><p className="listing-price"><strong>{formatNaira(apartment.defaultPriceMinor)}</strong><span className="price-unit">{apartment.mode === "SHARED" ? "per occupant" : apartment.pricingModel === "PER_PERSON" ? "per guest for the stay" : "per apartment for the stay"}</span></p><button type="button" className="btn secondary" onClick={() => setSelected(apartment)}>View details</button></div>
          </div>
        </article>;
      })}
    </div>
    {visibleApartments.length === 0 && <div className="apartment-filter-empty"><strong>No apartments match this filter.</strong><span>Try another stay type or view all apartments.</span><button type="button" className="btn secondary" onClick={() => setApartmentFilter("ALL")}>Show all apartments</button></div>}

    <dialog ref={dialogRef} className={`apartment-detail-dialog${needsBedspaceSelection ? " has-bedspace-selection" : ""}${selected?.mode === "PRIVATE" ? " is-private-apartment" : ""}`} onCancel={(event) => { event.preventDefault(); setSelected(null); }}>
      {selected && <>
        <button className="dialog-close" type="button" aria-label="Close apartment details" onClick={() => setSelected(null)}>×</button>
        <div className="apartment-detail-layout">
          <div className="apartment-detail-photo"><ImageCarousel images={selected.images.length ? selected.images : selected.image ? [selected.image] : []} alt={selected.name} /></div>
          <div className="apartment-detail-copy">
            <header className="apartment-detail-intro">
              <span className="eyebrow">{selected.lodgeName ?? lodgeName}</span><h2>{selected.name}</h2>
              {sameNameCount(selected) > 1 && <p className="apartment-listing-identity">Option {sameNamePosition(selected)} of {sameNameCount(selected)} in this lodge</p>}
              <div className="badge-row"><Badge tone="brand">{selected.mode === "PRIVATE" ? "Private" : "Shared"}</Badge>{selected.genderRestriction !== "ANY" && <Badge>{selected.genderRestriction === "MALE" ? "Male only" : "Female only"}</Badge>}<span className={`apartment-availability ${selected.availableStock > 0 ? "is-available" : "is-sold-out"}`}><span aria-hidden="true" />{availabilityLabel(selected.availableStock, selected.mode)}</span></div>
            </header>
            <section className="apartment-detail-facts" aria-label="Apartment features">
              {formatStayRange(selected.checkInDate, selected.checkOutDate) && <div className="apartment-duration-summary"><strong>Duration:</strong><span>{formatStayRange(selected.checkInDate, selected.checkOutDate)}</span></div>}
              {selected.bedTypes.length + selected.bedSizes.length > 0 && <div className="apartment-bed-summary"><strong>Beds:</strong><span>{formatBedSummary(selected.bedTypes, selected.bedSizes)}</span></div>}
              <div className="apartment-amenity-summary"><h3>All amenities</h3>{selected.facilities.length ? <ul className="amenity-list">{selected.facilities.map((amenity) => <li key={amenity}>{expandAmenity(amenity)}</li>)}</ul> : <p>Contact the lodge for amenity details.</p>}</div>
            </section>
            <div className="apartment-detail-action-row">
              <div className="detail-price"><strong>{formatNaira(selected.defaultPriceMinor)}</strong><span>{selected.mode === "SHARED" ? "per occupant" : selected.pricingModel === "PER_PERSON" ? "per guest" : "per apartment"}</span></div>
              <button className={`btn${needsBedspaceSelection ? " bedspace-add-action" : ""}`} type="button" disabled={needsBedspaceSelection ? !(selectedBeds[selected.id]?.length) || selectedBedspaceOptions.length === 0 : selected.availableStock === 0} onClick={() => addToBag(selected)}>{selected.availableStock === 0 && !needsBedspaceSelection ? "Sold out" : bag.some((item) => item.categoryId === selected.id) ? "Add another" : "Add to bag"}</button>
            </div>
            {selected.mode === "SHARED" && selected.customerSelectsBedspace && <fieldset className="bedspace-pick-list"><legend>Choose bedspaces</legend>{selectedBedspaceOptions.length ? <BedspaceSeatMap key={selected.id} options={selectedBedspaceOptions} selectedIds={selectedBeds[selected.id] ?? []} onToggle={(id) => setSelectedBeds((current) => ({ ...current, [selected.id]: (current[selected.id] ?? []).includes(id) ? (current[selected.id] ?? []).filter((selectedId) => selectedId !== id) : [...(current[selected.id] ?? []), id] }))} /> : <p>No bedspaces are available right now.</p>}</fieldset>}
          </div>
        </div>
      </>}
    </dialog>

    {bagOpen && <div className="bag-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) closeBag(); }}>
      <aside ref={bagDrawerRef} className="bag-drawer" role="dialog" aria-modal="true" aria-labelledby="bag-title" tabIndex={-1} onMouseDown={(event) => event.stopPropagation()}>
        <header><div><span className="eyebrow">Your selection</span><h2 id="bag-title">{checkout ? "Checkout" : "Your bag"}</h2></div><button type="button" className="dialog-close" aria-label="Close bag" onClick={closeBag}>×</button></header>
        {bag.length === 0 ? <div className="bag-empty"><p>Your bag is empty.</p><button className="btn" type="button" onClick={() => setBagOpen(false)}>Keep shopping</button></div> : checkout ? <form className="stack bag-checkout-form" onSubmit={submitCheckout}>
          <p>One payment covers {bag.reduce((sum, item) => sum + item.quantity, 0)} accommodation item{bag.reduce((sum, item) => sum + item.quantity, 0) === 1 ? "" : "s"}.</p>
          <div className="checkout-order-summary"><strong>Order summary</strong>{bag.map((item) => <div key={item.categoryId}><span>{item.name} × {item.quantity}<small>{[item.lodgeName, item.stay].filter(Boolean).join(" · ")}</small></span><strong>{formatNaira(itemAmount(item))}</strong></div>)}</div>
          <label className="field"><span>Full name</span><input required value={bookerName} onChange={(event) => setBookerName(event.target.value)} autoComplete="name" /></label>
          <label className="field"><span>Phone / WhatsApp number</span><input required type="tel" value={bookerPhone} onChange={(event) => setBookerPhone(event.target.value)} autoComplete="tel" /></label>
          <label className="field"><span>Email address</span><input required type="email" value={bookerEmail} onChange={(event) => setBookerEmail(event.target.value)} autoComplete="email" /></label>
          <div className="coupon-checkout-control"><label className="field"><span>Discount code <small className="field-hint">Optional</small></span><input value={couponCode} onChange={(event) => { setCouponCode(event.target.value.toUpperCase()); setCouponQuote(null); setCouponError(""); }} autoComplete="off" maxLength={32} placeholder="Enter a code" /></label><button type="button" className="btn secondary coupon-apply-button" onClick={applyCoupon} disabled={applyingCoupon}>{applyingCoupon ? "Checking…" : "Apply"}</button></div>
          {couponError && <p className="coupon-feedback is-error" role="alert">{couponError}</p>}
          {activeCoupon && <p className="coupon-feedback is-success" role="status">{activeCoupon.code} applied · you save {formatNaira(activeCoupon.discountMinor)}.</p>}
          <label className="gift-booking-toggle"><input type="checkbox" checked={giftBooking} onChange={(event) => setGiftBooking(event.target.checked)} /><span><strong>Gift this to someone</strong><small>Recipient will receive the gift in their mailbox.</small></span></label>
          {giftBooking && <fieldset className="bag-guest-group"><legend>Recipient details</legend><label className="field"><span>Recipient name</span><input required value={recipientName} onChange={(event) => setRecipientName(event.target.value)} autoComplete="name" /></label><label className="field"><span>Recipient phone number</span><input required type="tel" value={recipientPhone} onChange={(event) => setRecipientPhone(event.target.value)} autoComplete="tel" /></label><label className="field"><span>Recipient email</span><input required type="email" value={recipientEmail} onChange={(event) => setRecipientEmail(event.target.value)} autoComplete="email" /></label></fieldset>}
          {bag.filter((item) => item.mode === "SHARED").map((item) => <fieldset className="bag-guest-group" key={item.categoryId}><legend>{item.name} · Shared space gender</legend>{!giftBooking && <p>Choose your gender so we can check it against the selected room.</p>}{Array.from({ length: item.quantity }, (_, unitIndex) => <label className="field" key={unitIndex}><span>{item.bedspaceIds?.[unitIndex] ? `BDS ${item.bedspaceLabels?.[unitIndex]?.letter ?? liveApartments.find((apartment) => apartment.id === item.categoryId)?.bedspaceOptions.find((bedspace) => bedspace.id === item.bedspaceIds?.[unitIndex])?.letter ?? "—"}` : `Space ${unitIndex + 1}`} · {giftBooking ? "Recipient gender" : "Your gender"}</span><select required value={getGuests(item)[unitIndex]?.gender ?? ""} onChange={(event) => { const guests = [...getGuests(item)]; guests[unitIndex] = { ...(guests[unitIndex] ?? { name: giftBooking ? recipientName : bookerName, gender: "" }), gender: event.target.value as Guest["gender"] }; updateGuests(item.categoryId, guests); }}><option value="">Choose gender</option><option value="FEMALE">Female</option><option value="MALE">Male</option></select></label>)}</fieldset>)}
          {error && <div className="alert" role="alert">{error}</div>}
          <div className="bag-checkout-footer">
            <p className="checkout-assurance">Secure payment by Paystack. Please review our <a href="/terms" target="_blank" rel="noopener noreferrer">booking terms</a> and <a href="/refund-policy" target="_blank" rel="noopener noreferrer">refund policy</a> before paying.</p>
            {activeCoupon && <><div className="bag-total coupon-subtotal"><span>Subtotal</span><strong>{formatNaira(activeCoupon.subtotalMinor)}</strong></div><div className="bag-total coupon-saving"><span>Discount · {activeCoupon.code}</span><strong>−{formatNaira(activeCoupon.discountMinor)}</strong></div></>}
            <div className="bag-total"><span>{activeCoupon ? "Total" : "Subtotal"}</span><strong>{formatNaira(activeCoupon?.amountMinor ?? total)}</strong></div>
            <div className="bag-checkout-actions">
              <button className="btn" type="submit" disabled={busy}>{busy ? "Preparing checkout…" : "Continue to payment"}</button>
              <button type="button" className="btn secondary" onClick={() => setCheckout(false)}>Back to bag</button>
            </div>
          </div>
        </form> : <>
          <div className="bag-items">{bag.map((item) => <article className="bag-item" key={item.categoryId}><div><strong>{item.name} × {item.quantity}</strong><span>{formatNaira(itemAmount(item))}</span>{item.bedspaceLabels?.length ? <span>{item.bedspaceLabels.map((bedspace) => [bedspace.floorName, bedspace.roomName, `BDS ${bedspace.letter}`].filter(Boolean).join(" · ")).join(", ")}</span> : null}<div className="bag-quantity"><button type="button" aria-label={`Decrease ${item.name} quantity`} disabled={item.quantity <= 1} onClick={() => setBag((current) => current.map((entry) => entry.categoryId === item.categoryId ? { ...entry, quantity: entry.quantity - 1, bedspaceIds: entry.bedspaceIds?.slice(0, -1), bedspaceLabels: entry.bedspaceLabels?.slice(0, -1) } : entry))}>−</button><span>Quantity {item.quantity}</span>{(!item.customerSelectsBedspace || item.mode === "PRIVATE") && <button type="button" aria-label={`Increase ${item.name} quantity`} disabled={item.quantity >= Math.min(item.availableStock ?? Number.POSITIVE_INFINITY, item.maxOrderQuantity ?? Number.POSITIVE_INFINITY)} onClick={() => setBag((current) => current.map((entry) => entry.categoryId === item.categoryId ? { ...entry, quantity: entry.quantity + 1 } : entry))}>+</button>}</div></div><button className="text-button remove-bag-item" type="button" onClick={() => setBag((current) => current.filter((entry) => entry.categoryId !== item.categoryId))}>Remove</button></article>)}</div>
          <div className="bag-total"><span>Total</span><strong>{formatNaira(total)}</strong></div>
          <div className="bag-actions"><button type="button" className="btn" onClick={() => setCheckout(true)}>Checkout</button><button type="button" className="btn secondary" onClick={() => setBagOpen(false)}>Keep shopping</button></div>
        </>}
      </aside>
    </div>}
  </>;
}

function expandAmenity(name: string) {
  return name.trim().toLowerCase() === "ac" ? "Air Conditioner" : name.replace(/\bac\b/gi, "Air Conditioner");
}

function availabilityLabel(count: number, mode: "PRIVATE" | "SHARED") {
  if (count <= 0) return "Fully booked";
  const unit = mode === "SHARED" ? (count === 1 ? "bedspace" : "bedspaces") : (count === 1 ? "apartment" : "apartments");
  return `${count} ${unit} available`;
}

function formatBedSummary(types: string[], sizes: string[]) {
  if (types.length === 0) return sizes.join(" & ");
  return types.map((type, index) => sizes[index] ? `${type} (${sizes[index]})` : type).join(" & ");
}

function occupantLabel(count: number) {
  return `${count} ${count === 1 ? "Occupant" : "Occupants"}`;
}

function sharedCapacityLabel(apartment: ApartmentListing) {
  if (apartment.mode !== "SHARED") return "";
  const capacityByRoom = new Map<string, number>();
  for (const option of apartment.bedspaceOptions) {
    if (option.status !== "RETIRED") capacityByRoom.set(option.roomName, (capacityByRoom.get(option.roomName) ?? 0) + 1);
  }
  const capacities = [...new Set(capacityByRoom.values())].sort((a, b) => a - b);
  if (!capacities.length) return "";
  const capacity = capacities.length === 1 ? occupantLabel(capacities[0]!) : `${capacities[0]}–${capacities[capacities.length - 1]} Occupants`;
  return `${capacity} per room`;
}

type BedspaceOption = ApartmentListing["bedspaceOptions"][number];
function BedspaceSeatMap({ options, selectedIds, onToggle }: { options: BedspaceOption[]; selectedIds: string[]; onToggle: (id: string) => void }) {
  const floorNames = [...new Set(options.map((option) => option.floorName?.trim() || "Rooms"))];
  const hasFloors = floorNames.length > 1;
  const initialFloor = options.find((option) => selectedIds.includes(option.id))?.floorName?.trim() || floorNames.find((floorName) => options.some((option) => (option.floorName?.trim() || "Rooms") === floorName && option.status === "AVAILABLE")) || floorNames[0] || "Rooms";
  const [activeFloor, setActiveFloor] = useState(initialFloor);
  const [activeRoom, setActiveRoom] = useState("");
  const [step, setStep] = useState<"FLOOR" | "ROOM" | "BEDSPACE">(hasFloors ? "FLOOR" : "ROOM");
  const [roomFilter, setRoomFilter] = useState<"ALL" | "AVAILABLE" | "FULL">("ALL");
  const [roomPage, setRoomPage] = useState(0);
  const currentFloor = floorNames.includes(activeFloor) ? activeFloor : initialFloor;
  const floorOptions = floorNames.map((floorName) => {
    const floorRooms = options.filter((option) => (option.floorName?.trim() || "Rooms") === floorName);
    return { name: floorName, rooms: new Set(floorRooms.map((option) => option.roomName)).size, available: floorRooms.filter((option) => option.status === "AVAILABLE").length };
  });
  const floorBedspaces = options.filter((option) => (option.floorName?.trim() || "Rooms") === currentFloor);
  const roomNames = [...new Set(floorBedspaces.map((option) => option.roomName))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
  const availableByRoom = new Map(roomNames.map((roomName) => [roomName, floorBedspaces.filter((option) => option.roomName === roomName && option.status === "AVAILABLE").length]));
  const visibleRoomNames = roomNames.filter((name) => roomFilter === "ALL" || (roomFilter === "AVAILABLE" ? (availableByRoom.get(name) ?? 0) > 0 : (availableByRoom.get(name) ?? 0) === 0));
  const roomPageSize = 8;
  const pageCount = Math.max(1, Math.ceil(visibleRoomNames.length / roomPageSize));
  const currentRoomPage = Math.min(roomPage, pageCount - 1);
  const pagedRoomNames = visibleRoomNames.slice(currentRoomPage * roomPageSize, (currentRoomPage + 1) * roomPageSize);
  const displayedRoom = visibleRoomNames.includes(activeRoom) ? activeRoom : visibleRoomNames[0] ?? "";
  const activeRoomOptions = floorBedspaces.filter((option) => option.roomName === displayedRoom).sort((a, b) => a.letter.localeCompare(b.letter, undefined, { numeric: true, sensitivity: "base" }));
  const availableCount = activeRoomOptions.filter((option) => option.status === "AVAILABLE").length;
  const selectedCount = activeRoomOptions.filter((option) => selectedIds.includes(option.id)).length;
  const selectedTotal = selectedIds.length;

  // Keep the original room-and-bedspace layout for small apartments. The guided
  // floor → room → bedspace flow is reserved for larger dormitory inventories.
  const usesGuidedPicker = options.filter((option) => option.status !== "RETIRED").length > 4;

  if (!usesGuidedPicker) {
    return <div className="bedspace-room-picker is-compact">
      {hasFloors && <nav className="bedspace-floor-list" aria-label="Choose a floor">{floorOptions.map((floor) => <button key={floor.name} type="button" className={currentFloor === floor.name ? "is-active" : ""} aria-pressed={currentFloor === floor.name} onClick={() => { setActiveFloor(floor.name); setRoomFilter("ALL"); setRoomPage(0); const nextRoom = options.find((option) => (option.floorName?.trim() || "Rooms") === floor.name && option.status === "AVAILABLE")?.roomName ?? options.find((option) => (option.floorName?.trim() || "Rooms") === floor.name)?.roomName; setActiveRoom(nextRoom ?? ""); }}>{floor.name}<span>{floor.rooms} rooms · {floor.available} available</span></button>)}</nav>}
      <div className="bedspace-room-browser">
        {hasFloors && <span className="eyebrow">Choose a room on {currentFloor}</span>}
        {roomNames.length > 1 && <div className="bedspace-room-filters" aria-label="Filter rooms">{([{ key: "ALL", label: "All rooms", count: roomNames.length }, { key: "AVAILABLE", label: "Available", count: roomNames.filter((name) => (availableByRoom.get(name) ?? 0) > 0).length }, { key: "FULL", label: "Full", count: roomNames.filter((name) => (availableByRoom.get(name) ?? 0) === 0).length }] as const).map((filter) => <button key={filter.key} type="button" className={roomFilter === filter.key ? "is-active" : ""} aria-pressed={roomFilter === filter.key} onClick={() => setRoomFilter(filter.key)}>{filter.label}<span>{filter.count}</span></button>)}</div>}
        {visibleRoomNames.length === 0 ? <p className="empty-state">No rooms match this filter.</p> : <div className="bedspace-room-list" aria-label={`${currentFloor} rooms`}>{visibleRoomNames.map((roomName) => {
          const roomOptions = floorBedspaces.filter((option) => option.roomName === roomName);
          const available = roomOptions.filter((option) => option.status === "AVAILABLE").length;
          const capacity = roomOptions.filter((option) => option.status !== "RETIRED").length;
          const selectedInRoom = roomOptions.filter((option) => selectedIds.includes(option.id)).length;
          return <button className={`bedspace-room-option${displayedRoom === roomName ? " is-active" : ""}`} key={roomName} type="button" aria-pressed={displayedRoom === roomName} onClick={() => setActiveRoom(roomName)}><strong>{roomName}</strong><span>{available === 0 ? "Full" : available === capacity && selectedInRoom === 0 ? `${capacity} available` : `${available} available`}</span></button>;
        })}</div>}
      </div>
      {displayedRoom ? <section className="bedspace-active-room" aria-label={`${currentFloor}, ${displayedRoom} bedspaces`}>
        <header><div><h3>{displayedRoom}</h3><p>{availableCount} of {activeRoomOptions.filter((option) => option.status !== "RETIRED").length} bedspaces available</p></div>{selectedCount > 0 && <span>{selectedCount} selected</span>}</header>
        <div className="bedspace-seat-grid">{activeRoomOptions.map((option) => {
          const isAvailable = option.status === "AVAILABLE";
          const isSelected = selectedIds.includes(option.id);
          const stateText = option.status === "HELD" ? "On hold" : option.status === "OCCUPIED" ? "Occupied" : isAvailable ? "Available" : "Unavailable";
          return <button key={option.id} type="button" className={`bedspace-seat${isSelected ? " is-selected" : ""}${!isAvailable ? " is-unavailable" : ""}`} disabled={!isAvailable} aria-pressed={isSelected} onClick={() => onToggle(option.id)}><strong>BDS {option.letter}</strong><span>{isSelected ? "Selected" : stateText}</span></button>;
        })}</div>
      </section> : <p className="empty-state">No rooms match this filter.</p>}
    </div>;
  }

  function chooseFloor(floorName: string) {
    const floorRooms = options.filter((option) => (option.floorName?.trim() || "Rooms") === floorName);
    setActiveFloor(floorName);
    setActiveRoom(floorRooms.find((option) => option.status === "AVAILABLE")?.roomName ?? floorRooms[0]?.roomName ?? "");
    setRoomFilter("ALL");
    setRoomPage(0);
    setStep("ROOM");
  }

  return <div className={`bedspace-room-picker is-step-${step.toLowerCase()}`}>
    <header className="bedspace-step-heading">
      <div><span className="eyebrow">{hasFloors ? `Step ${step === "FLOOR" ? 1 : step === "ROOM" ? 2 : 3} of 3` : `Step ${step === "ROOM" ? 1 : 2} of 2`}</span><h3>{step === "FLOOR" ? "Choose a floor" : step === "ROOM" ? `Choose a room${hasFloors ? ` on ${currentFloor}` : ""}` : "Choose your bedspace(s)"}</h3></div>
      {selectedTotal > 0 && <span className="bedspace-selected-total">{selectedTotal} selected</span>}
    </header>

    {step === "FLOOR" && <nav className="bedspace-floor-list" aria-label="Choose a floor">{floorOptions.map((floor) => <button key={floor.name} type="button" onClick={() => chooseFloor(floor.name)}><strong>{floor.name}</strong><span>{floor.rooms} rooms · {floor.available} bedspaces available</span></button>)}</nav>}

    {step === "ROOM" && <section className="bedspace-room-browser" aria-label="Choose a room">
      <div className="bedspace-step-actions">{hasFloors && <button type="button" className="btn secondary" onClick={() => setStep("FLOOR")}>← Change floor</button>}{roomNames.length > 1 && <div className="bedspace-room-filters" aria-label="Filter rooms">{([{ key: "ALL", label: "All rooms", count: roomNames.length }, { key: "AVAILABLE", label: "Available", count: roomNames.filter((name) => (availableByRoom.get(name) ?? 0) > 0).length }, { key: "FULL", label: "Full", count: roomNames.filter((name) => availableByRoom.get(name) === 0).length }] as const).map((filter) => <button key={filter.key} type="button" className={roomFilter === filter.key ? "is-active" : ""} aria-pressed={roomFilter === filter.key} onClick={() => { setRoomFilter(filter.key); setRoomPage(0); }}>{filter.label}<span>{filter.count}</span></button>)}</div>}</div>
      {visibleRoomNames.length === 0 ? <p className="empty-state">No rooms match this filter.</p> : <div className="bedspace-room-list" aria-label={`${currentFloor} rooms`}>{pagedRoomNames.map((roomName) => {
        const roomOptions = floorBedspaces.filter((option) => option.roomName === roomName);
        const available = availableByRoom.get(roomName) ?? 0;
        const capacity = roomOptions.filter((option) => option.status !== "RETIRED").length;
        const inUse = capacity - available;
        return <button className="bedspace-room-option" key={roomName} type="button" onClick={() => { setActiveRoom(roomName); setStep("BEDSPACE"); }}><strong>{roomName}</strong><span>{available ? `${capacity} bedspaces · ${available} available` : `Full · ${inUse} bedspaces`}</span></button>;
      })}</div>}
      {visibleRoomNames.length > roomPageSize && <nav className="bedspace-room-pagination" aria-label="Room pages"><span>Showing {currentRoomPage * roomPageSize + 1}–{Math.min((currentRoomPage + 1) * roomPageSize, visibleRoomNames.length)} of {visibleRoomNames.length} rooms</span><div><button type="button" disabled={currentRoomPage === 0} onClick={() => setRoomPage((page) => Math.max(0, page - 1))}>Previous</button><span>Page {currentRoomPage + 1} of {pageCount}</span><button type="button" disabled={currentRoomPage >= pageCount - 1} onClick={() => setRoomPage((page) => Math.min(pageCount - 1, page + 1))}>Next</button></div></nav>}
    </section>}

    {step === "BEDSPACE" && displayedRoom && <section className="bedspace-active-room" aria-label={`${currentFloor}, ${displayedRoom} bedspaces`}>
      <div className="bedspace-step-actions"><button type="button" className="btn secondary" onClick={() => setStep("ROOM")}>← Back to {displayedRoom} rooms</button>{hasFloors && <button type="button" className="text-button" onClick={() => setStep("FLOOR")}>Change floor</button>}</div>
      <header><div><h3>{currentFloor} · {displayedRoom}</h3><p>{activeRoomOptions.filter((option) => option.status !== "RETIRED").length} bedspaces · {availableCount} available</p></div>{selectedCount > 0 && <span>{selectedCount} selected here</span>}</header>
      <p className="bedspace-step-hint">Select one or more available bedspaces. Your selections stay saved as you move between rooms.</p>
      <div className="bedspace-seat-grid">{activeRoomOptions.map((option) => {
        const isAvailable = option.status === "AVAILABLE";
        const isSelected = selectedIds.includes(option.id);
        const stateText = option.status === "HELD" ? "On hold" : option.status === "OCCUPIED" ? "Occupied" : isAvailable ? "Available" : "Unavailable";
        return <button key={option.id} type="button" className={`bedspace-seat${isSelected ? " is-selected" : ""}${!isAvailable ? " is-unavailable" : ""}`} disabled={!isAvailable} aria-pressed={isSelected} onClick={() => onToggle(option.id)}><strong>BDS {option.letter}</strong><span>{isSelected ? "Selected" : stateText}</span></button>;
      })}</div>
      <button type="button" className="btn secondary bedspace-another-room" onClick={() => setStep("ROOM")}>Choose another room</button>
    </section>}
  </div>;
}
