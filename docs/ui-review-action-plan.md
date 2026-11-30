# Guest UI review: separation and implementation

This action plan records what the attached audit says, what the current source confirms, and what still needs a screenshot or product decision. The audit's original scope note is stale: this project now has shadcn/ui components and Tailwind configuration, alongside the established CSS design system.

## Verified in source and addressed in this pass

- Accommodation results already fetch and display `proximityKm`; the truthy check hid a valid `0 km`, and nearest-first sorting was missing. Preserve the existing feature and correct those gaps.
- Apartment details already use native `<dialog>`. The bag still used a custom overlay; convert it to a native modal dialog to get browser-managed focus containment and Escape behavior.
- Listing photo wrappers contained carousel buttons inside a fake button. Keep the pointer shortcut, remove the invalid nested button semantics, and leave the sibling “View details” control as the keyboard path.
- Availability labels need correct singular/plural wording. Zero-count filters should remain visible but disabled so users can understand the available filter set.
- Apartment amenity overview should use the full amenity list when no subset is configured.
- Lodge search with no results needs a direct recovery action.
- FAQ title used an `h3` as the page heading and reused an admin-specific class. Give it a public-page `h1` structure.
- Carousel controls were below the app's 44px touch target; add swipe support and enlarge the arrows.
- Lodge cards advertised a photo count but switched images on hover with no user-controlled carousel. Keep the card preview stable; guests can use the full carousel after opening the lodge.
- Checkout fields use inconsistent labels. Standardize the main contact fields and explain Paystack/terms before payment.
- Internal guest navigation used full-page anchors despite Next.js route navigation. Switch local links to Next links; keep the external YMR Global destination as a normal anchor.
- Accessibility semantics on data tables and checkbox/radio accent color have simple, verifiable fixes.

## Verified already present (do not re-implement)

- `proximityKm` is already selected in `listActiveLodges` and shown in accommodation cards.
- The home/accommodation copy already says “choose the apartment that suits you.”
- Native apartment details dialog and reduced-motion handling already exist.
- The design system already uses a 44px tap-target token.

## Needs screenshots or live-state confirmation

The audit refers to screenshots 1–9, but those images were not included with the pasted document. Claims about a particular card's stretch, visual crowding, contrast appearance, hero composition, or a specific screen's pagination cannot be reliably confirmed from text alone. These are intentionally not treated as verified defects. The code-level fixes above do not depend on those claims.

## Product choices and defaults used

- Keep the bag's checkout state in the lodge browser for now. A global bag provider would require moving coupled checkout, guest/gift forms, coupon validation, inventory caps, and bedspace state. Instead, the bag should retain lodge/stay context and offer a direct link back to that lodge. This avoids a risky checkout rewrite; a global provider remains a separate product/architecture decision.
- Do not add “Only N left” scarcity language. Use accurate neutral counts; urgency copy can harm trust if availability changes between render and checkout.
- Stop automatically advancing lodge-card previews. A card preview has no pause control; the detail page already has an interactive carousel.
- Keep client/server page boundaries intact. Search and sorting remain URL-backed server forms until a deliberate client-filtering design is approved; no silent model change.
- Do not merge the separate booking and bag checkout flows without checking all live entry points and complimentary booking behavior.
- Do not make a featured-lodge section or invent event dates. Home highlights should only be designed when their data and editorial ordering are agreed.

## Deferred technical cleanup

Splitting the large global stylesheet, deduplicating pagination/metric helpers, and broad admin heading cleanup are codebase refactors rather than findings required to resolve the verified guest-flow issues above. Address those in a separate scoped pass with visual regression review.
