"use client";

import { useMemo, useState } from "react";

type BedspaceStatus = "AVAILABLE" | "BLOCKED" | "MAINTENANCE" | "RETIRED";
type Room = {
  room: { id: string; name: string };
  bedspaceList: Array<{ id: string; letter: string; status: BedspaceStatus }>;
};

const STATUS_LABEL: Record<BedspaceStatus, string> = {
  AVAILABLE: "Available",
  BLOCKED: "Blocked",
  MAINTENANCE: "Maintenance",
  RETIRED: "Retired",
};
const PAGE_SIZE = 8;

export function ApartmentRoomInventory({ apartmentId, rooms, canManageCapacity = false }: { apartmentId: string; rooms: Room[]; canManageCapacity?: boolean }) {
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
  const totalSpaces = rooms.reduce((total, room) => total + room.bedspaceList.filter((space) => space.status !== "RETIRED").length, 0);
  const availableSpaces = rooms.reduce((total, room) => total + room.bedspaceList.filter((space) => space.status === "AVAILABLE").length, 0);
  const needsAttention = rooms.reduce((total, room) => total + room.bedspaceList.filter((space) => space.status !== "AVAILABLE").length, 0);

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
          {needsAttention > 0 && <span><strong>{needsAttention}</strong> unavailable</span>}
        </div>
      </header>

      <form method="post" action={`/api/admin/apartments/${apartmentId}`} className="room-add-form">
        <input type="hidden" name="intent" value="add-room" />
        <div><strong>Add a room</strong><span>Choose how many bedspaces to create with it.</span></div>
        <label className="field" htmlFor="new-room-bedspaces"><span>Bedspaces</span><input id="new-room-bedspaces" name="bedspaceCount" type="number" min="1" defaultValue={4} required /></label>
        <button className="btn secondary" type="submit">Add room</button>
      </form>

      <div className="room-manager-workspace">
        <section className="room-browser-panel" aria-label="Room list">
          <div className="room-browser-toolbar">
            <label className="room-browser-search"><span className="sr-only">Search rooms</span><input type="search" value={search} onChange={(event) => updateSearch(event.target.value)} placeholder="Search by room name" /></label>
            <span className="room-browser-count">{filteredRooms.length} {filteredRooms.length === 1 ? "room" : "rooms"}</span>
          </div>
          {visibleRooms.length ? <div className="room-manager-list">
            {visibleRooms.map((room) => {
              const available = room.bedspaceList.filter((space) => space.status === "AVAILABLE").length;
              const total = room.bedspaceList.filter((space) => space.status !== "RETIRED").length;
              return <button type="button" key={room.room.id} className={`room-manager-option${selectedRoom?.room.id === room.room.id ? " is-selected" : ""}`} aria-pressed={selectedRoom?.room.id === room.room.id} onClick={() => setSelectedId(room.room.id)}>
                <span className="room-manager-option-top"><strong>{room.room.name}</strong><span className={`room-availability-tag${available === 0 && total > 0 ? " is-full" : ""}`}>{available === 0 && total > 0 ? "Full" : `${available} available`}</span></span>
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
          <header><div><span className="eyebrow">Selected room</span><h3 id="selected-room-title">{selectedRoom.room.name}</h3><p>{selectedRoom.bedspaceList.filter((space) => space.status !== "RETIRED").length} bedspaces · {selectedRoom.bedspaceList.filter((space) => space.status === "AVAILABLE").length} available</p></div></header>
          <div className="room-inspector-beds" aria-label={`${selectedRoom.room.name} bedspaces`}>
            {selectedRoom.bedspaceList.length ? selectedRoom.bedspaceList.map((space) => <div className={`room-inspector-bed is-${space.status.toLowerCase()}`} key={space.id}><strong>{space.letter}</strong><span>{STATUS_LABEL[space.status]}</span></div>) : <p className="room-manager-empty">This room has no bedspaces yet.</p>}
          </div>
          <div className="room-inspector-actions">
            {canManageCapacity && selectedRoom.bedspaceList.length > 0 && <form method="post" action={`/api/admin/apartments/${apartmentId}`} className="room-action-form">
              <input type="hidden" name="intent" value="bedspace-count" /><input type="hidden" name="roomId" value={selectedRoom.room.id} />
              <label className="field" htmlFor={`bedspaceCount-${selectedRoom.room.id}`}><span>Number of bedspaces</span><input id={`bedspaceCount-${selectedRoom.room.id}`} name="bedspaceCount" type="number" min="1" max="200" defaultValue={selectedRoom.bedspaceList.filter((space) => space.status !== "RETIRED").length} required /></label>
              <button className="btn secondary" type="submit">Save capacity</button>
            </form>}
            <form method="post" action={`/api/admin/apartments/${apartmentId}`} className="room-action-form">
              <input type="hidden" name="intent" value="add-bedspaces" /><input type="hidden" name="roomId" value={selectedRoom.room.id} />
              <label className="field" htmlFor={`addCount-${selectedRoom.room.id}`}><span>Add bedspaces</span><input id={`addCount-${selectedRoom.room.id}`} name="addCount" type="number" min="1" defaultValue={1} required /></label>
              <button className="btn secondary" type="submit">Add spaces</button>
            </form>
            {selectedRoom.bedspaceList.length > 0 && <form method="post" action={`/api/admin/apartments/${apartmentId}`} className="room-action-form room-status-form">
              <input type="hidden" name="intent" value="bedspace-status" />
              <label className="field" htmlFor="room-bedspace-status-target"><span>Update a bedspace</span><select id="room-bedspace-status-target" name="bedspaceId">{selectedRoom.bedspaceList.map((space) => <option key={space.id} value={space.id}>{space.letter} · {STATUS_LABEL[space.status]}</option>)}</select></label>
              <label className="field" htmlFor="room-bedspace-new-status"><span>New status</span><select id="room-bedspace-new-status" name="status" defaultValue="AVAILABLE">{Object.entries(STATUS_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <button className="btn secondary" type="submit">Update status</button>
            </form>}
          </div>
        </section> : <section className="room-inspector room-inspector-empty"><p>Select a room to manage its bedspaces.</p></section>}
      </div>
    </section>
  );
}
