// Shared domain types for the Event Ticket Booking API.

export type Category = 'concert' | 'conference' | 'sports' | 'theatre';
export type Role = 'user' | 'admin';
export type BookingStatus = 'confirmed' | 'cancelled';

export interface User { id: string; name: string; email: string; role: Role }

/** Event as returned by the API. `seatsAvailable` is the number of seats still free. */
export interface Event {
  id: string; code: string; name: string; venue: string; category: Category;
  startsAt: string; price: number; seatsAvailable: number; description: string; imageUrl: string;
}

/** Body accepted by POST /api/events and PUT /api/events/:id. */
export interface EventInput {
  code: string; name: string; venue: string; category: string; startsAt: string;
  price: number; seatsAvailable: number; description?: string; imageUrl?: string;
}

export interface Booking {
  id: string; userId: string; eventId: string; tickets: number; totalPrice: number; bookedAt: string; status: BookingStatus;
}

export interface SearchFilters { q?: string; category?: string; from?: string; to?: string; minPrice?: string; maxPrice?: string }

export interface RegistrationInput { name: unknown; email: unknown; password: unknown }

export interface RateLimit { windowMs: number; max: number }
