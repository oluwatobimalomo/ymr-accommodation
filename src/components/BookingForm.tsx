"use client";

import { useEffect, useState } from "react";
import { Bedspace } from "./Bedspace";
import { formatNaira } from "@/lib/format-currency";

interface BedspaceData {
  id: string;
  letter: string;
  status: "AVAILABLE" | "HELD" | "OCCUPIED" | "BLOCKED" | "MAINTENANCE" | "RETIRED";
}
interface RoomData {
  id: string;
  name: string;
  genderRestriction: "ANY" | "MALE" | "FEMALE";
  bedspaces: BedspaceData[];
}
interface Props {
  categoryId: string;
  mode: "PRIVATE" | "SHARED";
  pricingModel: "PER_UNIT" | "PER_PERSON";
  priceMinor: number;
  customerSelectsBedspace: boolean;
  customerSelectsRoom: boolean;
  allowEntireRoomBooking: boolean;
  rooms: RoomData[];
  action: string;
  complimentary?: boolean;
}

interface OccupantDraft {
  bedspaceId?: string;
  roomLabel?: string;
}

const MAX_COMPLIMENTARY_SPACES = 100;

export function BookingForm({
  categoryId,
  mode,
  pricingModel,
  priceMinor,
  customerSelectsBedspace,
  customerSelectsRoom,
  allowEntireRoomBooking,
  rooms,
  action,
  complimentary = false,
}: Props) {
  const [liveRooms, setLiveRooms] = useState(rooms);
  const [selected, setSelected] = useState<OccupantDraft[]>([]);
  const [entireRoomId, setEntireRoomId] = useState<string | null>(null);
  const [autoCount, setAutoCount] = useState(1);
  const [isGiftBooking, setIsGiftBooking] = useState(false);
  const [bookerName, setBookerName] = useState("");
  const [bookerPhone, setBookerPhone] = useState("");
  const [bookerEmail, setBookerEmail] = useState("");
  const [couponCode, setCouponCode] = useState("");
  const [couponQuote, setCouponQuote] = useState<{ code: string; discountMinor: number; amountMinor: number; requestKey: string } | null>(null);
  const [couponFeedback, setCouponFeedback] = useState("");
  const [applyingCoupon, setApplyingCoupon] = useState(false);
  const [bookerGender, setBookerGender] = useState<"MALE" | "FEMALE" | "">("");
  // Only relevant when there's more than one room: which room the customer
  // is currently looking at. A single-room apartment skips this entirely
  // and behaves exactly as before. This is what keeps the page usable for
  // an apartment with many rooms (e.g. 190) - only one room's grid ever
  // renders at once, instead of rendering all of them unconditionally.
  const [viewingRoomId, setViewingRoomId] = useState<string | null>(rooms.length === 1 ? rooms[0]!.id : null);
  const [roomSearch, setRoomSearch] = useState("");
  const [roomPage, setRoomPage] = useState(1);

  // Refresh only inventory status while the booking page is active. The
  // server rechecks availability during checkout, so this is display freshness.
  useEffect(() => {
    if (mode !== "SHARED" || !customerSelectsBedspace) return;
    let stopped = false;
    let inFlight = false;
    let lastRequestAt = 0;
    const refreshAvailability = async (force = false) => {
      if (stopped || document.visibilityState !== "visible" || inFlight) return;
      if (!force && Date.now() - lastRequestAt < 5_000) return;
      inFlight = true;
      lastRequestAt = Date.now();
      try {
        const response = await fetch(`/api/booking/${encodeURIComponent(categoryId)}/availability`, { cache: "no-store" });
        if (!response.ok) return;
        const result = await response.json() as { bedspaces?: Array<{ id: string; status: BedspaceData["status"] }> };
        if (stopped || !Array.isArray(result.bedspaces)) return;
        const statusById = new Map(result.bedspaces.map((bedspace) => [bedspace.id, bedspace.status]));
        setLiveRooms((current) => {
          let changed = false;
          const next = current.map((room) => {
            let roomChanged = false;
            const bedspaces = room.bedspaces.map((bedspace) => {
              const status = statusById.get(bedspace.id);
              if (!status || status === bedspace.status) return bedspace;
              changed = true;
              roomChanged = true;
              return { ...bedspace, status };
            });
            return roomChanged ? { ...room, bedspaces } : room;
          });
          return changed ? next : current;
        });
      } catch {
        // Availability is revalidated on submit; a transient refresh failure
        // should not interrupt the booking form.
      } finally {
        inFlight = false;
      }
    };
    void refreshAvailability(true);
    const timer = window.setInterval(() => void refreshAvailability(), 30_000);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refreshAvailability();
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshWhenVisible);
    };
  }, [categoryId, customerSelectsBedspace, mode]);

  // If a different customer takes a bedspace that this visitor selected,
  // remove it from their draft instead of leaving a stale selected tile.
  useEffect(() => {
    const availableIds = new Set(
      liveRooms.flatMap((room) => room.bedspaces.filter((bedspace) => bedspace.status === "AVAILABLE").map((bedspace) => bedspace.id)),
    );
    setSelected((prev) => prev.filter((slot) => !slot.bedspaceId || availableIds.has(slot.bedspaceId)));
    setEntireRoomId((prev) => {
      if (!prev) return null;
      const room = liveRooms.find((candidate) => candidate.id === prev);
      return room && room.bedspaces.length > 0 && room.bedspaces.every((bedspace) => bedspace.status === "AVAILABLE") ? prev : null;
    });
  }, [liveRooms]);

  const usesBedspacePicker = mode === "SHARED" && customerSelectsBedspace;
  const usesAutoCount = mode === "SHARED" && !customerSelectsBedspace;
  // A private listing is already the accommodation the guest selected. The
  // underlying unit is allocated automatically, so there is no second picker.
  const needsRoomPicker = usesBedspacePicker && liveRooms.length > 1;

  const occupantSlots: OccupantDraft[] = usesBedspacePicker ? selected : Array.from({ length: autoCount }, () => ({}));
  const couponRequestKey = `${couponCode.trim().toUpperCase()}|${bookerEmail.trim().toLowerCase()}|${bookerPhone.replace(/\D/g, "")}|${occupantSlots.length}`;
  const activeCoupon = couponQuote?.requestKey === couponRequestKey ? couponQuote : null;

  async function applyCoupon() {
    setCouponFeedback("");
    if (!couponCode.trim() || !bookerEmail.trim() || !bookerPhone.trim() || occupantSlots.length === 0) {
      setCouponFeedback("Enter your contact details, choose your bedspaces and enter a code first.");
      return;
    }
    setApplyingCoupon(true);
    try {
      const response = await fetch("/api/booking/apply-coupon", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: couponCode, email: bookerEmail, phone: bookerPhone, items: [{ categoryId, quantity: pricingModel === "PER_PERSON" ? occupantSlots.length : 1 }] }) });
      const result = await response.json() as { code?: string; discountMinor?: number; amountMinor?: number; error?: string };
      if (!response.ok || !result.code || result.discountMinor === undefined || result.amountMinor === undefined) throw new Error(result.error ?? "We could not apply that discount code.");
      setCouponQuote({ code: result.code, discountMinor: result.discountMinor, amountMinor: result.amountMinor, requestKey: couponRequestKey });
      setCouponFeedback(`${result.code} applied. You save ${formatNaira(result.discountMinor)}.`);
    } catch (error) {
      setCouponQuote(null);
      setCouponFeedback(error instanceof Error ? error.message : "We could not apply that discount code.");
    } finally { setApplyingCoupon(false); }
  }

  function toggleBedspace(roomName: string, bedspace: BedspaceData) {
    if (entireRoomId) return; // entire-room mode replaces individual picking
    setSelected((prev) => {
      const exists = prev.find((p) => p.bedspaceId === bedspace.id);
      if (exists) return prev.filter((p) => p.bedspaceId !== bedspace.id);
      if (complimentary && prev.length >= MAX_COMPLIMENTARY_SPACES) return prev;
      return [...prev, { bedspaceId: bedspace.id, roomLabel: roomName }];
    });
  }

  function toggleEntireRoom(room: RoomData) {
    if (entireRoomId === room.id) {
      setEntireRoomId(null);
      setSelected([]);
      return;
    }
    setEntireRoomId(room.id);
    setSelected(room.bedspaces.map((b) => ({ bedspaceId: b.id, roomLabel: room.name })));
  }

  const canSubmit = usesBedspacePicker ? occupantSlots.length > 0 : autoCount > 0;
  const viewingRoom = liveRooms.find((r) => r.id === viewingRoomId);
  const matchingRooms = liveRooms.filter((room) => room.name.toLocaleLowerCase().includes(roomSearch.trim().toLocaleLowerCase()));
  const roomPageCount = Math.max(1, Math.ceil(matchingRooms.length / 12));
  const visibleRooms = matchingRooms.slice((roomPage - 1) * 12, roomPage * 12);
  const totalMinor = pricingModel === "PER_PERSON" ? priceMinor * occupantSlots.length : priceMinor;

  return (
    <form method="post" action={action} className={`stack${complimentary ? " complimentary-booking-form" : ""}`}>
      <input type="hidden" name="categoryId" value={categoryId} />
      <input type="hidden" name="occupantCount" value={occupantSlots.length} />
      {entireRoomId && <input type="hidden" name="entireRoomId" value={entireRoomId} />}

      {usesBedspacePicker && needsRoomPicker && !viewingRoom && (
        <div className="stack">
          <div className="room-picker-heading"><div><h2>Choose a room</h2><p>{liveRooms.length} rooms. Search by room name, then choose one to see its bedspaces.</p></div><span>{matchingRooms.length} shown</span></div>
          <label className="room-search"><span className="sr-only">Search rooms</span><input type="search" value={roomSearch} onChange={(event) => { setRoomSearch(event.target.value); setRoomPage(1); }} placeholder="Search rooms…" /></label>
          {matchingRooms.length === 0 ? <p className="empty-state">No rooms match “{roomSearch}”. Try another name.</p> : <div className="grid accommodation-listing-grid room-picker-grid">
            {visibleRooms.map((room) => {
              const availableCount = room.bedspaces.filter((b) => b.status === "AVAILABLE").length;
              return (
                <button
                  type="button"
                  key={room.id}
                  className="listing-card"
                  style={{ textAlign: "left", cursor: "pointer", font: "inherit" }}
                  onClick={() => setViewingRoomId(room.id)}
                >
                  <div className="listing-body">
                    <h3>{room.name}</h3>
                    <p className="listing-meta">
                      {availableCount} of {room.bedspaces.length} available
                    </p>
                  </div>
                </button>
              );
            })}
          </div>}
          {matchingRooms.length > 0 && <nav className="room-pagination" aria-label="Room pages"><span>Showing {(roomPage - 1) * 12 + 1}–{Math.min(roomPage * 12, matchingRooms.length)} of {matchingRooms.length}</span><div><button type="button" className="btn secondary" disabled={roomPage <= 1} onClick={() => setRoomPage((page) => page - 1)}>Previous</button><button type="button" className="btn secondary" disabled={roomPage >= roomPageCount} onClick={() => setRoomPage((page) => page + 1)}>Next</button></div></nav>}
        </div>
      )}

      {usesBedspacePicker && viewingRoom && (
        <div className="stack">
          <h2>Choose your bedspace{occupantSlots.length !== 1 ? "(s)" : ""}</h2>
          <p>Select one bedspace per person. Selected spaces turn into occupant fields below.</p>
          {needsRoomPicker && (
            <button type="button" className="btn secondary" onClick={() => setViewingRoomId(null)} style={{ alignSelf: "flex-start" }}>
              &larr; Choose a different room
            </button>
          )}
          {(() => {
            const room = viewingRoom;
            const allFree = room.bedspaces.every((b) => b.status === "AVAILABLE");
            return (
              <div className="card stack">
                <h3>{room.name}</h3>
                <div className="bed-row">
                  {room.bedspaces.map((b) => {
                    const isSelected = b.status === "AVAILABLE" && selected.some((s) => s.bedspaceId === b.id);
                    const state = isSelected ? "selected" : b.status === "AVAILABLE" ? "available" : b.status.toLowerCase();
                    return (
                      <Bedspace
                        key={b.id}
                        letter={b.letter}
                        state={state as "available" | "selected" | "occupied" | "held" | "blocked" | "maintenance"}
                        roomName={room.name}
                        onSelect={
                          b.status === "AVAILABLE" && !entireRoomId ? () => toggleBedspace(room.name, b) : undefined
                        }
                      />
                    );
                  })}
                </div>
                {allowEntireRoomBooking && allFree && room.bedspaces.length > 0 && (
                  <button type="button" className="btn secondary" onClick={() => toggleEntireRoom(room)}>
                    {entireRoomId === room.id ? "Cancel entire-room booking" : `Book entire room (${room.bedspaces.length} spaces)`}
                  </button>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {usesAutoCount && (
        <div className="field" style={{ maxWidth: "200px" }}>
          <label htmlFor="autoCount">Number of people</label>
          <input
            id="autoCount"
            type="number"
            min={1}
            max={20}
            value={autoCount}
            onChange={(e) => setAutoCount(Math.max(1, Number(e.target.value) || 1))}
          />
        </div>
      )}

      {complimentary && mode === "PRIVATE" && (
        <div className="field complimentary-quantity-control">
          <label htmlFor="complimentaryQuantity">Number of apartments / units</label>
          <input
            id="complimentaryQuantity"
            type="number"
            min={1}
            max={MAX_COMPLIMENTARY_SPACES}
            value={autoCount}
            onChange={(event) => setAutoCount(Math.min(MAX_COMPLIMENTARY_SPACES, Math.max(1, Number(event.target.value) || 1)))}
            required
          />
          <small className="field-hint">Each unit will be reserved for a named occupant and included in this booking.</small>
        </div>
      )}

      {occupantSlots.length > 0 && (
        <div className={`card stack booking-details-card${complimentary ? " complimentary-booking-details" : ""}`}>
          <h2>Your details</h2>
          <div className="field">
            <label htmlFor="bookerName">Full name</label>
            <input id="bookerName" name="bookerName" required autoComplete="name" value={bookerName} onChange={(event) => setBookerName(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="bookerPhone">Phone</label>
            <input id="bookerPhone" name="bookerPhone" type="tel" required autoComplete="tel" value={bookerPhone} onChange={(event) => setBookerPhone(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="bookerEmail">Email</label>
            <input id="bookerEmail" name="bookerEmail" type="email" required autoComplete="email" value={bookerEmail} onChange={(event) => setBookerEmail(event.target.value)} />
          </div>
          {!complimentary && <div className="coupon-checkout-control"><div className="field">
            <label htmlFor="couponCode">Discount code <small className="field-hint">Optional</small></label>
            <input id="couponCode" name="couponCode" value={couponCode} onChange={(event) => { setCouponCode(event.target.value.toUpperCase()); setCouponQuote(null); setCouponFeedback(""); }} autoComplete="off" maxLength={32} placeholder="Enter a code" />
          </div><button type="button" className="btn secondary coupon-apply-button" onClick={applyCoupon} disabled={applyingCoupon}>{applyingCoupon ? "Checking…" : "Apply"}</button></div>}
          {!complimentary && couponFeedback && <p className={`coupon-feedback${activeCoupon ? " is-success" : " is-error"}`} role={activeCoupon ? "status" : "alert"}>{couponFeedback}</p>}
          {!complimentary && <label className="gift-booking-toggle"><input type="checkbox" checked={isGiftBooking} onChange={(event) => setIsGiftBooking(event.target.checked)} /> <span><strong>Gift this to someone</strong><small>Enter their details so their reservation ticket can be sent to them.</small></span></label>}
          {mode === "SHARED" && !isGiftBooking && occupantSlots.length === 1 && <div className="field"><label htmlFor="bookerGender">Your gender</label><select id="bookerGender" required value={bookerGender} onChange={(event) => setBookerGender(event.target.value as "MALE" | "FEMALE" | "")}><option value="" disabled>Select</option><option value="MALE">Male</option><option value="FEMALE">Female</option></select></div>}
        </div>
      )}

      {occupantSlots.length > 0 && (isGiftBooking || occupantSlots.length > 1) && (
        <div className="stack">
          <h2>Occupant details</h2>
          {occupantSlots.map((slot, i) => (
            <div key={slot.bedspaceId ?? i} className="card stack booking-details-card">
              <h3>{isGiftBooking ? "Recipient" : `Occupant ${i + 1}`}{slot.roomLabel ? ` — ${slot.roomLabel}` : ""}</h3>
              {slot.bedspaceId && <input type="hidden" name={`occupant_bedspace_${i}`} value={slot.bedspaceId} />}
              <div className="field"><label htmlFor={`occupant_name_${i}`}>{isGiftBooking ? "Recipient name" : "Full name"}</label><input id={`occupant_name_${i}`} name={`occupant_name_${i}`} required autoComplete="name" /></div>
              {mode === "SHARED" ? <div className="field"><label htmlFor={`occupant_gender_${i}`}>Gender</label><select id={`occupant_gender_${i}`} name={`occupant_gender_${i}`} required defaultValue=""><option value="" disabled>Select</option><option value="MALE">Male</option><option value="FEMALE">Female</option></select></div> : <input type="hidden" name={`occupant_gender_${i}`} value="UNSPECIFIED" />}
              <div className="field"><label htmlFor={`occupant_phone_${i}`}>{isGiftBooking ? "Recipient phone number" : "Phone"}</label><input id={`occupant_phone_${i}`} name={`occupant_phone_${i}`} type="tel" autoComplete="tel" required={isGiftBooking} /></div>
              <div className="field"><label htmlFor={`occupant_email_${i}`}>{isGiftBooking ? "Recipient email" : "Email"}</label><input id={`occupant_email_${i}`} name={`occupant_email_${i}`} type="email" autoComplete="email" required={isGiftBooking} /></div>
            </div>
          ))}
        </div>
      )}

      {occupantSlots.length === 1 && !isGiftBooking && <><input type="hidden" name="occupant_name_0" value={bookerName} /><input type="hidden" name="occupant_gender_0" value={mode === "SHARED" ? bookerGender : "UNSPECIFIED"} /><input type="hidden" name="occupant_phone_0" value={bookerPhone} /><input type="hidden" name="occupant_email_0" value={bookerEmail} />{occupantSlots[0]?.bedspaceId && <input type="hidden" name="occupant_bedspace_0" value={occupantSlots[0].bedspaceId} />}</>}

      {complimentary && <div className="card field complimentary-reason-card"><label htmlFor="complimentaryReason">Reason for complimentary reservation</label><textarea id="complimentaryReason" name="reason" required minLength={5} maxLength={500} rows={3} placeholder="e.g. YMR Secretariat guest accommodation" /></div>}

      <div className="booking-total" aria-live="polite">
        <span><strong>{activeCoupon ? "Total after discount" : occupantSlots.length ? (pricingModel === "PER_PERSON" ? "Estimated total" : "Accommodation total") : "Your total"}</strong><small>{occupantSlots.length ? (pricingModel === "PER_PERSON" ? `${occupantSlots.length} guest${occupantSlots.length === 1 ? "" : "s"} × ${formatNaira(priceMinor)} per person` : "For this accommodation") : "Select bedspaces to calculate your total."}{activeCoupon && <><br />{formatNaira(totalMinor)} subtotal · {activeCoupon.code} saves {formatNaira(activeCoupon.discountMinor)}</>}</small></span>
        <strong>{complimentary ? "Complimentary" : occupantSlots.length ? formatNaira(activeCoupon?.amountMinor ?? totalMinor) : "—"}</strong>
      </div>

      <button className="btn" type="submit" disabled={!canSubmit}>
        {complimentary ? "Create complimentary booking" : "Review and reserve"}
      </button>
    </form>
  );
}
