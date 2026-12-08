import "./load-env";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { events, facilities, permissions, rolePermissions, roles, userRoles, users } from "@/db/schema";
import { hashPassword, MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import { PERMISSIONS } from "@/lib/authz/permissions";
import { ROLE_DEFINITIONS } from "@/lib/authz/roles";

async function main() {
  const db = getDb();

  // Permissions (idempotent)
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    await db.insert(permissions).values({ key, description }).onConflictDoUpdate({
      target: permissions.key,
      set: { description },
    });
  }

  // Roles and their permission sets (idempotent; re-running re-syncs system roles)
  for (const def of ROLE_DEFINITIONS) {
    const [role] = await db
      .insert(roles)
      .values({ key: def.key, name: def.name, description: def.description, lodgeScoped: def.lodgeScoped })
      .onConflictDoUpdate({
        target: roles.key,
        set: { name: def.name, description: def.description, lodgeScoped: def.lodgeScoped },
      })
      .returning();
    if (!role) throw new Error(`Could not upsert role ${def.key}`);
    await db.delete(rolePermissions).where(eq(rolePermissions.roleId, role.id));
    await db
      .insert(rolePermissions)
      .values(def.permissions.map((permissionKey) => ({ roleId: role.id, permissionKey })));
  }

  // Event. Dates are left empty (set them in Admin > Events once that exists).
  // Status is force-set to OPEN on every seed run: there's no admin events UI
  // yet to change it, and DRAFT would silently block every booking attempt.
  await db
    .insert(events)
    .values({
      name: "Young Ministers Retreat 2026",
      slug: "ymr-2026",
      year: 2026,
      status: "OPEN",
      currency: "NGN",
      bookingRefPrefix: "YMR26-ACM",
    })
    .onConflictDoUpdate({ target: events.slug, set: { status: "OPEN" } });

  // First Super Admin
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (email && password) {
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`SEED_ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
    const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!existing) {
      const [user] = await db
        .insert(users)
        .values({ email, name: "Super Admin", passwordHash: await hashPassword(password) })
        .returning();
      const [role] = await db.select().from(roles).where(eq(roles.key, "super_admin")).limit(1);
      if (user && role) await db.insert(userRoles).values({ userId: user.id, roleId: role.id });
      console.log(`Created Super Admin ${email}`);
    } else {
      console.log(`Super Admin ${email} already exists; left unchanged.`);
    }
  }
  // Standard facility list (section 7 of the brief). Configurable — more can
  // be added later from Admin > Facilities without a code change.
  const standardFacilities = [
    "Bed",
    "Fan",
    "Air Conditioner",
    "Television",
    "Refrigerator",
    "Reading Table/Chair",
    "Upholstery",
    "Water Heater",
    "Kitchenette",
    "Microwave",
    "Electric Kettle",
    "Wardrobe",
    "Complimentary Breakfast",
  ];
  for (const [i, name] of standardFacilities.entries()) {
    await db.insert(facilities).values({ name, sortOrder: i }).onConflictDoNothing({ target: facilities.name });
  }

  console.log("Seed complete.");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
