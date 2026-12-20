# Pogoo: Build Spec for Pilot v1

Working name. It can be changed anytime in one config file.

## 1. Goal

Local goods transport booking for Kozhikode. Customers book a bike, 3 wheeler or Tata Ace. Nearby drivers accept. The customer pays the driver directly in cash or UPI. The platform records a commission for every trip and collects it from drivers weekly. Pilot target: 5 to 10 drivers and a few hundred trips.

## 2. Tech stack

- Next.js (App Router) with TypeScript and Tailwind, installable as a PWA
- Supabase: Postgres, Auth, Realtime, Storage, Row Level Security
- Vercel for hosting, GitHub for the code
- Maps: MapLibre with OpenStreetMap tiles and OSRM routing for distance (no billing needed). Google Maps can be added later.
- App name, rates and commission percent live in config and a settings table, never hard coded

## 3. Roles

Customer, Driver, Admin (the owner).

## 4. Login (pilot)

- Customers: email magic link or Google sign in. A 10 digit phone number is collected in the profile and validated.
- Drivers: invited by the admin. Phone, vehicle and documents are recorded at approval.
- Later phase: SMS OTP, once an SMS provider and DLT registration are ready.

## 5. Data model (Postgres)

- profiles: id (auth user), role, full_name, phone, created_at
- drivers: id (profile), vehicle_type, vehicle_number, upi_id, status (pending, approved, paused, rejected), is_online, last_lat, last_lng, last_seen_at, document file paths
- bookings: id, customer_id, driver_id (nullable), pickup_text, pickup_lat, pickup_lng, drop_text, drop_lat, drop_lng, vehicle_type, goods_note, distance_km, estimated_fare, final_fare (nullable), loading_help, payment_mode (cash or upi), payment_received, status, cancelled_by, rating, created_at and a timestamp for each step
- booking_events: booking_id, status, at, actor (audit trail)
- settings: key and value. Holds rate per km and minimum fare for each vehicle, commission_percent, loading_help_fee, dispatch_radius_km, request_timeout_seconds, commission_due_days
- commission_ledger: id, booking_id, driver_id, fare, commission_amount, week_start, settled, settlement_id
- settlements: id, driver_id, week_start, amount, paid_at, marked_by (admin), note

## 6. Booking flow

Status: requested, accepted, at_pickup, picked_up, delivered. Or cancelled, expired.

- Dispatch: a new request is shown to approved, online drivers with the same vehicle type within dispatch_radius_km (default 5). The first driver to accept wins. Use one atomic SQL update (update bookings set driver_id = me, status = accepted where id = this and status = requested) so two drivers can never both win.
- Expiry: with no driver after request_timeout_seconds (default 120) the request expires. The customer can retry.
- Cancel: the customer can cancel until pickup. A driver can cancel with a reason, and the admin sees the count.
- Realtime: the customer sees status and driver location. The driver sees new requests instantly.
- Privacy: each side sees the other’s phone number only after accept.

## 7. Fare

Calculated on the server only. Fare = max(minimum fare, rate per km x distance) + optional loading help. The customer sees a range of plus or minus 10 percent. The driver may enter a final fare at delivery. A reason is required if it differs from the estimate by more than 20 percent. Commission uses the final fare.

## 8. Payments (pilot, no gateway)

- The customer picks Cash or UPI before booking.
- For UPI, show the driver’s UPI ID and a QR after accept. The money goes straight to the driver.
- The driver taps Payment received at delivery.
- On delivered, write a commission_ledger row: commission = final_fare x commission_percent / 100 (default 10, editable by admin).
- No customer money passes through the platform in this phase.

## 9. Weekly commission

- The admin page lists each driver with the commission due this week and any older dues.
- The driver pays the owner by UPI. The admin marks it settled.
- If a due stays unpaid beyond commission_due_days, the admin can pause the driver in one tap. Paused drivers cannot go online.

## 10. Screens

Customer: book (pickup, drop, vehicle, goods, payment mode), estimate, request, live tracking with status steps, cancel, rate, history.

Driver: online toggle, incoming request card with accept or skip and a countdown, active trip stepper, mark payment received, earnings today and this week, commission due.

Admin: dashboard (trips, delivered, fare value, average rating), driver approvals with document view, bookings list, rates and commission settings, weekly settlements, pause or approve drivers.

## 11. Security rules (must have)

- Row Level Security on every table. Customers read only their own bookings. Drivers read open requests that match them and their own trips. Everything else needs the admin role.
- Never trust the client for fare, commission, role or status changes. Do these in server code or Postgres functions.
- Driver documents go in a private Storage bucket with signed URLs, readable only by the admin and that driver.
- Validate all input: 10 digit phone, coordinates inside the pilot area, text length. Rate limit booking creation.
- Escape all user text. Keep secrets in environment variables and never in the repo.
- Ask for location with clear consent. Privacy policy and terms pages must exist before any real user.

## 12. Milestones (build in this order)

1. Foundation: project setup, Supabase schema, RLS, auth, roles, admin seed. Done when the three roles can log in and see only their own data.
2. Customer booking: estimate and save to the database. Done when the booking row has a correct server calculated fare.
3. Driver app: approval, online toggle, realtime requests, atomic accept, trip stepper. Done when two phones complete a trip end to end.
4. Money tracking: payment received, commission ledger, weekly settlement page, pause driver.
5. Maps and quality: real distance, live driver location, ratings, history, cancel and expiry.
6. Polish: PWA install, error states, Malayalam label toggle, README, deploy to Vercel.

## 13. Out of scope for v1

Online payment gateway, SMS OTP, in-app chat, multiple cities, native iOS app, surge pricing.

## 14. Owner checklist before starting

- Final app name, plus GitHub, Supabase and Vercel accounts
- 5 to 10 drivers with phone, vehicle number, UPI ID, RC and licence copies
- Rates and commission percent decided
- A CA or RTO check on business registration, GST and Kerala aggregator or delivery licensing (not verified here)
