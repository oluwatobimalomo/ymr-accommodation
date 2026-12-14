"use client";

import { useState } from "react";
import { ImageUploadInput } from "@/components/ImageUploadInput";
import { ApartmentStayDates } from "@/components/ApartmentStayDates";

interface Facility {
  id: string;
  name: string;
}

interface Props {
  lodgeId: string;
  facilities: Facility[];
  action: string;
  defaultCheckInDate?: string | null;
  defaultCheckOutDate?: string | null;
}

const BED_TYPES = ["Single Bed", "Double Bed", "Bunk", "Triple Bed"];
const BED_SIZES = ["4x6", "6x6", "3x6", "5x6"];

export function ApartmentForm({ lodgeId, facilities, action, defaultCheckInDate, defaultCheckOutDate }: Props) {
  const [mode, setMode] = useState<"PRIVATE" | "SHARED">("PRIVATE");
  const [useFloorPlan, setUseFloorPlan] = useState(false);
  const [floorPlan, setFloorPlan] = useState([
    { floorName: "Ground Floor", groups: [{ roomCount: 2, bedspaceCount: 20 }, { roomCount: 2, bedspaceCount: 30 }] },
    { floorName: "First Floor", groups: [{ roomCount: 2, bedspaceCount: 20 }, { roomCount: 2, bedspaceCount: 30 }] },
  ]);
  const [selectedFacilities, setSelectedFacilities] = useState<string[]>([]);
  const [overviewFacilities, setOverviewFacilities] = useState<string[]>([]);
  const amenityOptions = facilities.filter((f) => !["air conditioning", "bed"].includes(f.name.trim().toLowerCase()));

  return (
    <form method="post" action={action} encType="multipart/form-data" className="stack apartment-form">
      <input type="hidden" name="lodgeId" value={lodgeId} />
      <input type="hidden" name="mode" value={mode} />

      <div className="field">
        <label htmlFor="name">Apartment name</label>
        <input id="name" name="name" required placeholder="Chalet A" />
      </div>

      <ApartmentStayDates checkInDate={defaultCheckInDate} checkOutDate={defaultCheckOutDate} />

      <div className="field">
        <label htmlFor="mode-select">Mode</label>
        <select id="mode-select" value={mode} onChange={(e) => setMode(e.target.value as "PRIVATE" | "SHARED")}>
          <option value="PRIVATE">Private</option>
          <option value="SHARED">Shared</option>
        </select>
      </div>

      {mode === "PRIVATE" ? (
        <>
          <div className="field">
            <label htmlFor="privateUnitCount">Number of bookable rooms (optional)</label>
            <input id="privateUnitCount" name="unitCount" type="number" min="1" max="200" defaultValue={1} />
            <p className="listing-meta" style={{ margin: 0 }}>
              Each room will be listed as a separate bookable unit. Leave at 1 for a single apartment.
            </p>
          </div>
          <div className="field">
            <label htmlFor="priceNaira">Total apartment price for this stay (₦)</label>
            <input id="priceNaira" name="priceNaira" type="number" min="0" step="0.01" required />
          </div>
        </>
      ) : (
        <>
          <div className="field">
            <label htmlFor="dormitory-layout">Room layout</label>
            <select id="dormitory-layout" value={useFloorPlan ? "floor-plan" : "uniform"} onChange={(event) => setUseFloorPlan(event.target.value === "floor-plan")}>
              <option value="uniform">Same number of bedspaces in every room</option>
              <option value="floor-plan">Set rooms by floor</option>
            </select>
            <p className="listing-meta" style={{ margin: 0 }}>Choose a floor plan to set different bedspace counts for each group of rooms.</p>
          </div>
          <div className="field">
            <label htmlFor="genderRestriction">Gender</label>
            <select id="genderRestriction" name="genderRestriction" defaultValue="ANY">
              <option value="ANY">Any</option>
              <option value="MALE">Male</option>
              <option value="FEMALE">Female</option>
            </select>
          </div>
          {!useFloorPlan && <div className="field">
            <label htmlFor="bedspaceCount">Number of bedspaces per room</label>
            <input id="bedspaceCount" name="bedspaceCount" type="number" min="1" required defaultValue={4} />
          </div>}
          {!useFloorPlan && <div className="field">
            <label htmlFor="roomCount">Number of rooms</label>
            <input id="roomCount" name="roomCount" type="number" min="1" max="200" defaultValue={1} />
            <p className="listing-meta" style={{ margin: 0 }}>
              For a single dormitory hall, leave this at 1. For many small identical rooms (e.g. 190 rooms of 4), set the
              count here and they&rsquo;ll all be created together under this one listing.
            </p>
          </div>}
          {useFloorPlan && <>
            <input type="hidden" name="roomPlan" value={JSON.stringify(floorPlan)} />
            <div className="floor-plan-editor">
              <div className="floor-plan-heading"><div><strong>Floor plan</strong><p className="listing-meta">Group rooms with the same bedspace capacity.</p></div><span>{floorPlan.reduce((rooms, floor) => rooms + floor.groups.reduce((sum, group) => sum + group.roomCount, 0), 0)} rooms · {floorPlan.reduce((spaces, floor) => spaces + floor.groups.reduce((sum, group) => sum + group.roomCount * group.bedspaceCount, 0), 0)} bedspaces</span></div>
              {floorPlan.map((floor, floorIndex) => <section className="floor-plan-card" key={floorIndex}>
                <div className="floor-plan-floor-heading"><label className="field"><span>Floor name</span><input value={floor.floorName} maxLength={60} onChange={(event) => setFloorPlan((current) => current.map((item, index) => index === floorIndex ? { ...item, floorName: event.target.value } : item))} /></label><button type="button" className="btn secondary" disabled={floorPlan.length <= 1} onClick={() => setFloorPlan((current) => current.filter((_, index) => index !== floorIndex))}>Remove floor</button></div>
                {floor.groups.map((group, groupIndex) => <div className="floor-plan-group" key={groupIndex}>
                  <label className="field"><span>Rooms</span><input type="number" min="0" max="200" value={group.roomCount} onChange={(event) => setFloorPlan((current) => current.map((item, index) => index === floorIndex ? { ...item, groups: item.groups.map((entry, i) => i === groupIndex ? { ...entry, roomCount: Number(event.target.value) } : entry) } : item))} /></label>
                  <label className="field"><span>Bedspaces in each room</span><input type="number" min="1" max="200" value={group.bedspaceCount} onChange={(event) => setFloorPlan((current) => current.map((item, index) => index === floorIndex ? { ...item, groups: item.groups.map((entry, i) => i === groupIndex ? { ...entry, bedspaceCount: Number(event.target.value) } : entry) } : item))} /></label>
                  <button type="button" className="text-button" aria-label={`Remove room group ${groupIndex + 1} from ${floor.floorName}`} disabled={floor.groups.length <= 1} onClick={() => setFloorPlan((current) => current.map((item, index) => index === floorIndex ? { ...item, groups: item.groups.filter((_, i) => i !== groupIndex) } : item))}>Remove group</button>
                </div>)}
                <button type="button" className="btn secondary" onClick={() => setFloorPlan((current) => current.map((item, index) => index === floorIndex ? { ...item, groups: [...item.groups, { roomCount: 1, bedspaceCount: 20 }] } : item))}>Add room group</button>
              </section>)}
              <button type="button" className="btn secondary" onClick={() => setFloorPlan((current) => [...current, { floorName: `Floor ${current.length + 1}`, groups: [{ roomCount: 1, bedspaceCount: 20 }] }])}>Add floor</button>
            </div>
          </>}
          <div className="field">
            <label htmlFor="priceNaira-shared">Total price per bedspace for this stay (₦)</label>
            <input id="priceNaira-shared" name="priceNaira" type="number" min="0" step="0.01" required />
          </div>
        </>
      )}

      {facilities.length > 0 && (
        <fieldset className="checkbox-field">
          <legend>Amenities</legend>
          <div className="stack amenity-create-list">
            {amenityOptions.map((f) => <div className="amenity-admin-row" key={f.id}>
              <label className="checkbox-option"><input type="checkbox" name="facilityIds" value={f.id} checked={selectedFacilities.includes(f.id)} onChange={(event) => { setSelectedFacilities((current) => event.target.checked ? [...current, f.id] : current.filter((id) => id !== f.id)); if (!event.target.checked) setOverviewFacilities((current) => current.filter((id) => id !== f.id)); }} /><span>{f.name}</span></label>
              <label className="checkbox-option"><input type="checkbox" name="overviewFacilityIds" value={f.id} checked={overviewFacilities.includes(f.id)} disabled={!selectedFacilities.includes(f.id)} onChange={(event) => { if (event.target.checked) { setOverviewFacilities((current) => [...current, f.id]); setSelectedFacilities((current) => current.includes(f.id) ? current : [...current, f.id]); } else setOverviewFacilities((current) => current.filter((id) => id !== f.id)); }} /><span>Show in overview</span></label>
            </div>)}
          </div>
          <p className="listing-meta">Select an amenity first, then choose whether it appears in the overview.</p>
        </fieldset>
      )}

      <fieldset className="checkbox-field">
        <legend>Bed type</legend>
        <p className="listing-meta">Choose the bed categories available in this apartment.</p>
        <div className="checkbox-grid">
          {BED_TYPES.map((bedType) => (
            <label className="checkbox-option" key={bedType}>
              <input type="checkbox" name="bedTypes" value={bedType} />
              <span>{bedType}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="checkbox-field">
        <legend>Bed size</legend>
        <div className="checkbox-grid">
          {BED_SIZES.map((bedSize) => (
            <label className="checkbox-option" key={bedSize}>
              <input type="checkbox" name="bedSizes" value={bedSize} />
              <span>{bedSize}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="field">
        <label htmlFor="images">Photos</label>
        <ImageUploadInput id="images" />
      </div>

      <button className="btn" type="submit">
        Save apartment
      </button>
    </form>
  );
}
