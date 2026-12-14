"use client";

import { useMemo, useState } from "react";

type BedspaceAvailability = "AVAILABLE" | "OCCUPIED" | "HELD" | "BLOCKED" | "MAINTENANCE" | "RETIRED";
type Room = {
  room: { id: string; name: string; floorName?: string | null };
  bedspaceList: Array<{ id: string; letter: string; status: Exclude<BedspaceAvailability, "OCCUPIED" | "HELD">; availability: BedspaceAvailability }>;
};

const STATUS_LABEL: Record<BedspaceAvailability, string> = {
  AVAILABLE: "Available",
  OCCUPIED: "Occupied",
  HELD: "On hold",
  BLOCKED: "Blocked",
  MAINTENANCE: "Maintenance",
  RETIRED: "Retired",
};
const EDITABLE_STATUS: Array<Exclude<BedspaceAvailability, "OCCUPIED" | "HELD" | "RETIRED">> = ["AVAILABLE", "BLOCKED", "MAINTENANCE"];
const PAGE_SIZE = 8;

export function ApartmentRoomInventory({ apartmentId, rooms, canEditInventory = false }: { apartmentId: string; rooms: Room[]; canEditInventory?: boolean }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [selectedId, setSelectedId] = useState(rooms[0]?.room.id ?? "");
  const filteredRooms = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return rooms.filter((room) => !term || room.room.name.toLocaleLowerCase().includes(term));
  }, [rooms, search]);
  const pageCount = Math.max(1, Math.ceil(filteredRooms.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const visibleRooms = filteredRooms.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const selectedRoom = rooms.find((room) => room.room.id === selectedId) ?? visibleRooms[0] ?? rooms[0];
  const visibleBedspaces = selectedRoom?.bedspaceList.filter((space) => space.status !== "RETIRED") ?? [];
  const totalSpaces = rooms.reduce((total, room) => total + room.bedspaceList.filter((space) => space.status !== "RETIRED").length, 0);
  const availableSpaces = rooms.reduce((total, room) => total + room.bedspaceList.filter((space) => space.availability === "AVAILABLE").length, 0);
  const unavailableSpaces = totalSpaces - availableSpaces;
  const bedspacesPerRoom = rooms.map((room) => room.bedspaceList.filter((space) => space.status !== "RETIRED").length);
  const roomsHaveSameCapacity = bedspacesPerRoom.length === 0 || bedspacesPerRoom.every((count) => count === bedspacesPerRoom[0]);
  const commonBedspaceCount = roomsHaveSameCapacity && bedspacesPerRoom.length ? bedspacesPerRoom[0] : null;

  function updateSearch(value: string) {
    setSearch(value);
    setPage(0);
  }

  return (
    <section className="card apartment-room-manager" aria-labelledby="room-manager-title">
      <header className="apartment-room-manager-heading">
        <div>
          <span className="eyebrow">Shared inventory</span>
          <h2 id="room-manager-title">Rooms &amp; bedspaces</h2>
          <p>Find a room to review its spaces and update availability.</p>
        </div>
        <div className="room-inventory-summary" aria-label="Inventory summary">
          <span><strong>{rooms.length}</strong> rooms</span>
          <span><strong>{totalSpaces}</strong> total bedspaces</span>
          <span><strong>{availableSpaces}</strong> available</span>
          {unavailableSpaces > 0 && <span><strong>{unavailableSpaces}</strong> unavailable</span>}
        </div>
      </header>

      {canEditInventory ? <form method="post" action={`/api/admin/apartments/${apartmentId}`} className="room-add-form">
        <div><strong>Bedspaces per room</strong><span>Every room in this apartment will have the same number.</span>{!roomsHaveSameCapacity && <span>Rooms currently differ. Choose the count to apply to all of them.</span>}</div>
        <label className="field" htmlFor="apartment-bedspaces-per-room"><span>Number of bedspaces</span><input id="apartment-bedspaces-per-room" name="bedspaceCount" type="number" min="1" max="200" defaultValue={commonBedspaceCount ?? ""} placeholder={roomsHaveSameCapacity ? "Enter a count" : "Mixed counts"} required /></label>
        {canEditInventory && rooms.length > 0 && <button className="btn secondary" type="submit" name="intent" value="bedspace-count">Apply to all rooms</button>}
        {canEditInventory && roomsHaveSameCapacity && <button className="btn" type="submit" name="intent" value="add-room">Add room</button>}
      </form> : <p className="listing-meta">{roomsHaveSameCapacity ? `Every room has ${commonBedspaceCount ?? 0} bedspaces.` : "Rooms in this apartment currently have different bedspace counts."}</p>}

      {canEditInventory && <form method="post" action={`/api/admin/apartments/${apartmentId}`} className="room-add-form">
        <input type="hidden" name="intent" value="room-count" />
        <div><strong>Number of rooms</strong><span>Only listed rooms appear in admin inventory and guest booking.</span></div>
        <label className="field" htmlFor="apartment-room-count"><span>Rooms</span><input id="apartment-room-count" name="roomCount" type="number" min="1" max="200" defaultValue={rooms.length} required /></label>
        <button className="btn secondary" type="submit">Apply room count</button>
      </form>}

      <div className="room-manager-workspace">
        <section className="room-browser-panel" aria-label="Room list">
          <div className="room-browser-toolbar">
            <label className="room-browser-search"><span className="sr-only">Search rooms</span><input type="search" value={search} onChange={(event) => updateSearch(event.target.value)} placeholder="Search by room name" /></label>
            <span className="room-browser-count">{filteredRooms.length} {filteredRooms.length === 1 ? "room" : "rooms"}</span>
          </div>
          {visibleRooms.length ? <div className="room-manager-list">
            {visibleRooms.map((room) => {
              const available = room.bedspaceList.filter((space) => space.availability === "AVAILABLE").length;
              const total = room.bedspaceList.filter((space) => space.status !== "RETIRED").length;
              return <button type="button" key={room.room.id} className={`room-manager-option${selectedRoom?.room.id === room.room.id ? " is-selected" : ""}`} aria-pressed={selectedRoom?.room.id === room.room.id} onClick={() => setSelectedId(room.room.id)}>
                <span className="room-manager-option-top"><strong>{room.room.name}</strong><span className={`room-availability-tag${available === 0 && total > 0 ? " is-full" : ""}`}>{available === 0 && total > 0 ? "Full" : `${available} available`}</span></span>
                {room.room.floorName && <span className="room-manager-floor">{room.room.floorName}</span>}
                <span>{total} {total === 1 ? "bedspace" : "bedspaces"}</span>
              </button>;
            })}
          </div> : <p className="room-manager-empty">No rooms match “{search}”.</p>}
          {filteredRooms.length > PAGE_SIZE && <nav className="room-manager-pagination" aria-label="Room list pages">
            <span>Page {safePage + 1} of {pageCount}</span>
            <div><button type="button" className="btn secondary" disabled={safePage === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}>Previous</button><button type="button" className="btn secondary" disabled={safePage >= pageCount - 1} onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}>Next</button></div>
          </nav>}
        </section>

        {selectedRoom ? <section className="room-inspector" aria-labelledby="selected-room-title">
          <header><div><span className="eyebrow">Selected room{selectedRoom.room.floorName ? ` · ${selectedRoom.room.floorName}` : ""}</span><h3 id="selected-room-title">{selectedRoom.room.name}</h3><p>{selectedRoom.bedspaceList.filter((space) => space.status !== "RETIRED").length} bedspaces · {selectedRoom.bedspaceList.filter((space) => space.availability === "AVAILABLE").length} available</p></div></header>
          <div className="room-inspector-beds" aria-label={`${selectedRoom.room.name} bedspaces`}>
            {visibleBedspaces.length ? visibleBedspaces.map((space) => <div className={`room-inspector-bed is-${space.availability.toLowerCase()}`} key={space.id}><strong>{space.letter}</strong><span>{STATUS_LABEL[space.availability]}</span></div>) : <p className="room-manager-empty">This room has no bedspaces yet.</p>}
          </div>
          <div className="room-inspector-actions">
            {visibleBedspaces.length > 0 && canEditInventory && <form method="post" action={`/api/admin/apartments/${apartmentId}`} className="room-action-form room-status-form">
              <input type="hidden" name="intent" value="bedspace-status" />
              <label className="field" htmlFor="room-bedspace-status-target"><span>Update a bedspace</span><select id="room-bedspace-status-target" name="bedspaceId">{visibleBedspaces.map((space) => <option key={space.id} value={space.id}>{space.letter} · {STATUS_LABEL[space.availability]}</option>)}</select></label>
              <label className="field" htmlFor="room-bedspace-new-status"><span>New status</span><select id="room-bedspace-new-status" name="status" defaultValue="AVAILABLE">{EDITABLE_STATUS.map((value) => <option key={value} value={value}>{STATUS_LABEL[value]}</option>)}</select></label>
              <button className="btn secondary" type="submit">Update status</button>
            </form>}
          </div>
        </section> : <section className="room-inspector room-inspector-empty"><p>Select a room to manage its bedspaces.</p></section>}
      </div>
    </section>
  );
}
