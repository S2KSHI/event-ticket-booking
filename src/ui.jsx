import { useEffect, useMemo, useState } from 'react';

export const CATEGORIES = ['concert', 'conference', 'sports', 'theatre'];
const label = value => value.charAt(0).toUpperCase() + value.slice(1);

const money = value => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 2,
}).format(Number(value) || 0);

async function api(path, options = {}) {
  const token = localStorage.getItem('token');
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  // An expired or revoked token: forget it and let the app return to the signed-out state.
  if (response.status === 401 && token) { localStorage.removeItem('token'); window.dispatchEvent(new Event('auth:expired')); }
  if (!response.ok) throw new Error(body?.error || 'Request failed. Please try again.');
  return body;
}

const toLocalDateTime = value => {
  const date = new Date(value);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
};

/** Moon/sun button that switches between light and dark mode and remembers the choice. */
function ThemeToggle() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'light');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);
  const next = theme === 'dark' ? 'light' : 'dark';
  return <button className="theme-switch" role="switch" aria-checked={theme === 'dark'} onClick={() => setTheme(next)} aria-label="Night mode" title={`Switch to ${next === 'dark' ? 'night' : 'day'} mode`}>
    <span className="theme-icon day" aria-hidden="true">☀</span><span className="theme-icon night" aria-hidden="true">☾</span><span className="theme-knob" />
  </button>;
}

function AuthDialog({ onAuth, onClose }) {
  const [mode, setMode] = useState('login');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const result = await api(`/auth/${mode}`, { method: 'POST', body: JSON.stringify(values) });
      localStorage.setItem('token', result.token);
      onAuth(result.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="overlay" onMouseDown={event => event.target === event.currentTarget && onClose()}>
    <form className="auth-card" onSubmit={submit}>
      <button className="close" type="button" onClick={onClose} aria-label="Close">×</button>
      <span className="eyebrow">YOUR NEXT NIGHT OUT</span>
      <h2>{mode === 'login' ? 'Welcome back' : 'Join the guest list'}</h2>
      <p className="muted">{mode === 'login' ? 'Sign in to manage your tickets.' : 'Create an account to reserve your place.'}</p>
      {mode === 'register' && <>
        <label>Your name<input name="name" autoComplete="name" required /></label>
        <label>Admin bootstrap code <span className="muted">(optional)</span>
          <input name="adminKey" type="password" autoComplete="new-password" placeholder="Leave blank for a standard account" />
        </label>
      </>}
      <label>Email address<input name="email" type="email" autoComplete="email" required /></label>
      <label>Password<input name="password" type="password" minLength="8" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required /></label>
      {error && <div className="error" role="alert">{error}</div>}
      <button className="button primary full" disabled={busy}>{busy ? 'One moment…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
      <p className="switch">{mode === 'login' ? 'New to Gather?' : 'Already have an account?'}{' '}
        <button type="button" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}>
          {mode === 'login' ? 'Create account' : 'Sign in'}
        </button>
      </p>
    </form>
  </div>;
}

function BookingDialog({ event, onClose, onBooked }) {
  const [tickets, setTickets] = useState('1');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const count = Number(tickets);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/events/${event.id}/book`, { method: 'POST', body: JSON.stringify({ tickets: count }) });
      onBooked(event.name);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <form className="auth-card" onSubmit={submit}>
      <button className="close" type="button" onClick={onClose} aria-label="Close">×</button>
      <span className="eyebrow">MAKE IT A NIGHT</span>
      <h2>Tickets for {event.name}</h2>
      <p className="muted">{event.seatsAvailable} seats are available at {money(event.price)} each.</p>
      <label>Number of tickets
        <input type="number" min="1" max={event.seatsAvailable} step="1" value={tickets} onChange={e => setTickets(e.target.value)} required />
      </label>
      <p className="total"><span>Total</span><strong>{money(event.price * (Number.isFinite(count) ? count : 0))}</strong></p>
      {error && <div className="error" role="alert">{error}</div>}
      <button className="button primary full" disabled={busy || !Number.isSafeInteger(count) || count < 1 || count > event.seatsAvailable}>
        {busy ? 'Booking…' : 'Confirm booking'}
      </button>
    </form>
  </div>;
}

function EventCard({ event, user, onAuth, onRefresh, onBooked, onManage }) {
  const [showBooking, setShowBooking] = useState(false);
  const started = new Date(event.startsAt) <= new Date();
  const category = event.category.toLowerCase();

  function book() {
    if (!user) return onAuth();
    setShowBooking(true);
  }

  return <>
    <article className="event-card">
      <div className={`event-art art-${category.replace(/[^a-z]/g, '')}`}>
        <span className="art-icon">{({ concert: '♫', conference: '◎', sports: '⚑', theatre: '✦' })[category] ?? '✦'}</span>
        <span className="category-tag">{event.category}</span>
      </div>
      <div className="event-info">
        <div className="event-date">{new Date(event.startsAt).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · {new Date(event.startsAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</div>
        <h3>{event.name}</h3>
        <p className="venue">⌖ &nbsp;{event.venue}</p>
        <div className="event-bottom">
          <div><strong>{money(event.price)}</strong><small>{event.seatsAvailable === 0 ? 'Sold out' : `${event.seatsAvailable} spots left`}</small></div>
          <button className="button book" disabled={started || event.seatsAvailable === 0} onClick={book}>
            {started ? 'Started' : event.seatsAvailable === 0 ? 'Sold out' : 'Get tickets ↗'}
          </button>
        </div>
        {user?.role === 'admin' && <div className="admin-actions">
          <button onClick={() => onManage('edit', event)}>Edit</button>
          <button onClick={() => onManage('seats', event)}>＋ Add seats</button>
          <button onClick={() => onManage('delete', event)}>Delete</button>
        </div>}
      </div>
    </article>
    {showBooking && <BookingDialog event={event} onClose={() => setShowBooking(false)} onBooked={name => { setShowBooking(false); onBooked(name); onRefresh(); }} />}
  </>;
}

function AdminForm({ event, mode, onDone, onClose }) {
  const [error, setError] = useState('');
  const fields = [
    ['code', 'Event code', 'text'], ['name', 'Event name', 'text'], ['venue', 'Venue', 'text'],
    ['category', 'Category', 'text'], ['startsAt', 'Date and time', 'datetime-local'],
    ['price', 'Ticket price', 'number'], ['seatsAvailable', 'Available seats', 'number'],
    ['description', 'Description', 'text'], ['imageUrl', 'Image URL (optional)', 'url'],
  ];
  const current = event ? { ...event, startsAt: toLocalDateTime(event.startsAt) } : {};

  async function submit(e) {
    e.preventDefault();
    setError('');
    const values = Object.fromEntries(new FormData(e.currentTarget));
    try {
      if (mode === 'seats') {
        await api(`/events/${event.id}/add-seats`, { method: 'POST', body: JSON.stringify({ seats: Number(values.seats) }) });
      } else {
        values.price = Number(values.price);
        values.seatsAvailable = Number(values.seatsAvailable);
        values.startsAt = new Date(values.startsAt).toISOString();
        await api(mode === 'edit' ? `/events/${event.id}` : '/events', {
          method: mode === 'edit' ? 'PUT' : 'POST', body: JSON.stringify(values),
        });
      }
      onDone();
    } catch (err) {
      setError(err.message);
    }
  }

  return <div className="overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <form className={`auth-card ${mode === 'create' || mode === 'edit' ? 'admin-form' : ''}`} onSubmit={submit}>
      <button className="close" type="button" onClick={onClose} aria-label="Close">×</button>
      <span className="eyebrow">ADMIN{mode === 'seats' ? ' · INVENTORY' : ''}</span>
      <h2>{mode === 'seats' ? 'Add seats' : mode === 'edit' ? 'Edit event' : 'Add an event'}</h2>
      {mode === 'seats' ? <>
        <p className="muted">{event.name} currently has {event.seatsAvailable} seats available.</p>
        <label>Number of seats<input name="seats" type="number" min="1" max="2147483647" step="1" required /></label>
      </> : fields.map(([name, text, type]) => <label key={name}>{text}
        {name === 'category' ? <select name="category" defaultValue={current.category ?? ''} required>
          <option value="" disabled>Choose a category</option>
          {CATEGORIES.map(item => <option key={item} value={item}>{label(item)}</option>)}
        </select> : <input name={name} type={type} min={type === 'number' ? '0' : undefined}
          max={name === 'price' ? '99999999.99' : name === 'seatsAvailable' ? '2147483647' : undefined}
          step={name === 'price' ? '0.01' : name === 'seatsAvailable' ? '1' : undefined}
          defaultValue={current[name] ?? ''}
          required={['code', 'name', 'venue', 'startsAt', 'price', 'seatsAvailable'].includes(name)} />}
      </label>)}
      {error && <div className="error" role="alert">{error}</div>}
      <button className="button primary full">{mode === 'edit' ? 'Save changes' : mode === 'seats' ? 'Add seats' : 'Publish event'}</button>
    </form>
  </div>;
}

function BookingsDialog({ bookings, loading, onClose, onCancel }) {
  return <div className="overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <section className="auth-card bookings-modal" aria-labelledby="tickets-title">
      <button className="close" onClick={onClose} aria-label="Close">×</button>
      <span className="eyebrow">YOUR PLANS</span>
      <h2 id="tickets-title">My tickets</h2>
      <p className="muted">Your confirmed and cancelled bookings are listed here.</p>
      {loading ? <p className="muted">Loading your tickets…</p> : bookings.length ? bookings.map(booking => {
        const cancellable = booking.status === 'confirmed' && new Date(booking.startsAt) > new Date();
        return <div className="booking-row" key={booking.id}>
          <div>
            <strong>{booking.name}</strong>
            <small>{new Date(booking.startsAt).toLocaleString()} · {booking.tickets} ticket{booking.tickets === 1 ? '' : 's'} · {money(booking.totalPrice)}</small>
          </div>
          {cancellable
            ? <button className="cancel" onClick={() => onCancel(booking)}>Cancel ticket</button>
            : <span className={`status ${booking.status === 'cancelled' ? 'muted' : ''}`}>{booking.status === 'cancelled' ? 'Cancelled' : 'Cancellation closed'}</span>}
        </div>;
      }) : <div className="empty compact"><span>✳</span><h3>No tickets yet</h3><p>Book an upcoming event and it will appear here.</p><a className="button book" href="#events" onClick={onClose}>Browse events ↓</a></div>}
    </section>
  </div>;
}

export default function App() {
  const [events, setEvents] = useState([]);
  const [user, setUser] = useState(null);
  const [auth, setAuth] = useState(false);
  const [adminForm, setAdminForm] = useState(null);
  const [bookings, setBookings] = useState([]);
  const [showBookings, setShowBookings] = useState(false);
  const [bookingsLoading, setBookingsLoading] = useState(false);
  const [bookingsAfterLogin, setBookingsAfterLogin] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All events');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [loadError, setLoadError] = useState('');

  const filters = useMemo(() => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (category !== 'All events') params.set('category', category.toLowerCase());
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (minPrice) params.set('minPrice', minPrice);
    if (maxPrice) params.set('maxPrice', maxPrice);
    return params.toString();
  }, [query, category, from, to, minPrice, maxPrice]);

  async function loadEvents() {
    if (!user) { setEvents([]); if (!localStorage.getItem('token')) setLoading(false); return; }
    setLoading(true);
    setLoadError('');
    try {
      setEvents(await api(`/events${filters ? `?${filters}` : ''}`));
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadEvents(); }, [filters, user]);
  useEffect(() => {
    const onExpired = () => { setUser(null); setNotice('Your session has ended. Please sign in again.'); };
    window.addEventListener('auth:expired', onExpired);
    return () => window.removeEventListener('auth:expired', onExpired);
  }, []);
  useEffect(() => {
    if (localStorage.getItem('token')) api('/auth/me').then(setUser).catch(() => { localStorage.removeItem('token'); setLoading(false); });
    else setLoading(false);
  }, []);

  async function loadBookings() {
    setBookingsLoading(true);
    try { setBookings(await api('/bookings/me')); }
    catch (err) { setNotice(err.message); }
    finally { setBookingsLoading(false); }
  }

  async function openBookings() {
    if (!user) { setBookingsAfterLogin(true); setAuth(true); return; }
    setShowBookings(true);
    await loadBookings();
  }

  async function handleAuth(newUser) {
    setUser(newUser);
    setAuth(false);
    if (bookingsAfterLogin) {
      setBookingsAfterLogin(false);
      setShowBookings(true);
      await loadBookings();
    }
  }

  async function cancelBooking(booking) {
    if (!window.confirm(`Cancel ${booking.tickets} ticket${booking.tickets === 1 ? '' : 's'} for ${booking.name}?`)) return;
    try {
      await api(`/bookings/${booking.id}/cancel`, { method: 'POST' });
      await loadBookings();
      await loadEvents();
      setNotice('Ticket cancelled. The seats are available again.');
    } catch (err) {
      setNotice(err.message);
    }
  }

  async function manageEvent(action, event) {
    if (action === 'delete') {
      if (!window.confirm(`Delete ${event.name}? Events with bookings cannot be deleted.`)) return;
      try { await api(`/events/${event.id}`, { method: 'DELETE' }); await loadEvents(); }
      catch (err) { setNotice(err.message); }
      return;
    }
    setAdminForm({ mode: action, event });
  }

  const categories = ['All events', ...CATEGORIES.map(label)];

  return <>
    <nav className="nav">
      <a className="brand" href="#top"><span className="brand-mark">g.</span> gather<span className="brand-dot">.</span></a>
      <div className="nav-right">
        <ThemeToggle />
        <a className="nav-link" href="#events">Events</a>
        <button className="nav-link" onClick={openBookings}>My tickets</button>
        {user?.role === 'admin' && <button className="nav-link" onClick={() => setAdminForm({ mode: 'create' })}>＋ Add event</button>}
        {user
          ? <><span className="user-name">{user.name}</span><button className="nav-link" onClick={() => { localStorage.removeItem('token'); setUser(null); }}>Sign out</button></>
          : <button className="button sign-in" onClick={() => setAuth(true)}>Sign in <span>↗</span></button>}
      </div>
    </nav>
    <main id="top">
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow"><span className="live-dot"/> GOOD THINGS ARE HAPPENING</div>
          <h1>Make room for<br/><em>something real.</em></h1>
          <p>Less scrolling. More stories to tell. Find your people and your next favorite night out.</p>
          <a className="hero-cta" href="#events">Explore what’s on <span>↓</span></a>
        </div>
        <div className="hero-visual"><div className="sun"/><div className="hero-orbit orbit-one"/><div className="hero-orbit orbit-two"/><div className="hero-sticker">GO<br/>WHERE<br/>YOU<br/>FEEL ALIVE <b>✳</b></div><div className="hero-caption">YOUR CITY, A LITTLE MORE ALIVE <span>✦</span></div></div>
        <div className="hero-index">EST. FOR THE MOMENTS<br/>THAT STAY WITH YOU <span>NO. 001 — 026</span></div>
      </section>
      <section className="events-section" id="events">
        <div className="section-heading"><div><div className="eyebrow">THE GOOD STUFF, COMING UP</div><h2>On the <em>calendar.</em></h2></div><div className="count-note">{events.length.toString().padStart(2, '0')} EVENTS & COUNTING <span>✳</span></div></div>
        <div className="toolbar">
          <div className="search"><span>⌕</span><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Find your next thing…" aria-label="Search events by name, venue, or category"/><kbd>↵</kbd></div>
          <div className="chips" aria-label="Filter by category">{categories.map(item => <button key={item} className={category === item ? 'chip active' : 'chip'} onClick={() => setCategory(item)}>{item}</button>)}</div>
        </div>
        <div className="range-filters">
          <label>From<input type="date" value={from} onChange={e => setFrom(e.target.value)}/></label>
          <label>Through<input type="date" value={to} onChange={e => setTo(e.target.value)}/></label>
          <label>Min price<input type="number" min="0" step="0.01" placeholder="$0" value={minPrice} onChange={e => setMinPrice(e.target.value)}/></label>
          <label>Max price<input type="number" min="0" step="0.01" placeholder="Any" value={maxPrice} onChange={e => setMaxPrice(e.target.value)}/></label>
          <button className="clear-filters" onClick={() => { setFrom(''); setTo(''); setMinPrice(''); setMaxPrice(''); setCategory('All events'); setQuery(''); }}>Clear filters</button>
        </div>
        {notice && <div className="notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss">×</button></div>}
        {!user && !loading ? <div className="empty"><span>✳</span><h3>Sign in to see what’s on</h3><p>Create a free account or log in to browse, search and book upcoming events.</p><button className="button primary" onClick={() => setAuth(true)}>Sign in</button></div>
          : loading ? <div className="empty">Finding the good stuff…</div>
          : loadError ? <div className="empty error-state"><span>!</span><h3>Events aren’t available right now</h3><p>{loadError}. Check that the API and PostgreSQL are running, then retry.</p><button className="button primary" onClick={loadEvents}>Retry</button></div>
            : events.length ? <div className="event-grid">{events.map(item => <EventCard key={item.id} event={item} user={user} onAuth={() => setAuth(true)} onRefresh={loadEvents} onBooked={name => setNotice(`Booking confirmed for ${name}. Open My tickets to see it.`)} onManage={manageEvent}/>)}</div>
              : <div className="empty"><span>✳</span><h3>Nothing on the calendar. Yet.</h3><p>Try another search or check back soon.</p><button className="button book" onClick={loadEvents}>Refresh events</button></div>}
      </section>
      <footer><a className="brand" href="#top"><span className="brand-mark">g.</span> gather<span className="brand-dot">.</span></a><a href="#events">Browse events</a><button onClick={openBookings}>My tickets</button><span>GOOD PLANS. GOOD PEOPLE. NO FOMO.</span></footer>
    </main>
    {auth && <AuthDialog onAuth={handleAuth} onClose={() => { setAuth(false); setBookingsAfterLogin(false); }}/ >}
    {adminForm && <AdminForm mode={adminForm.mode} event={adminForm.event} onDone={() => { setAdminForm(null); loadEvents(); }} onClose={() => setAdminForm(null)}/ >}
    {showBookings && <BookingsDialog bookings={bookings} loading={bookingsLoading} onClose={() => setShowBookings(false)} onCancel={cancelBooking}/ >}
  </>;
}
