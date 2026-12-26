import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Cart, Dish, Profile } from "../server/schema";
import "./style.css";

type User = Profile & { agent?: string };
type Order = { order_id: string; status: string; cart: Cart };
type Bubble = {
  role: "user" | "genie";
  text: string;
  traces?: string[];
  choices?: Dish[];
  preview?: Cart;
  high?: { confirmation_id: string; total: number };
};
const cities = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const empty: User = {
  city: "Bengaluru",
  diet: "veg",
  allergens: [],
  budget: 500,
  address: "",
};
const rupees = (n: number) => "₹" + n.toLocaleString("en-IN");
async function api(path: string, body?: any, method?: string) {
  const res = await fetch(path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.message ?? "Request failed.");
  return data;
}
const commerce = (tool: string, args: any = {}) =>
  api("/api/commerce/" + tool, args);
const brief = (s: string) => s.toLowerCase().replaceAll("_", " ");
function Brand() {
  return (
    <span className="brand">
      <span className="brandmark" aria-hidden="true">
        ✳
      </span>
      twiggy<span className="dot">.</span>
    </span>
  );
}
function Preview({ b }: { b: Cart }) {
  return (
    <div className="quote">
      <strong>Order preview</strong>
      {b.items.map((l) => (
        <div className="row" key={l.dish.id}>
          <span>
            {l.quantity} × {l.dish.name}
          </span>
          <b>{rupees(l.quantity * l.dish.price)}</b>
        </div>
      ))}
      <div className="row">
        <span>
          {b.address} · {b.eta_minutes} min
        </span>
        <strong>{rupees(b.total)}</strong>
      </div>
    </div>
  );
}
function Account({
  user,
  onDone,
  onClose,
}: {
  user: User | null;
  onDone: () => Promise<void>;
  onClose: () => void;
}) {
  const [tab, T] = useState(user ? "profile" : "signup"),
    [p, P] = useState<User>(user ?? empty),
    [email, E] = useState(""),
    [password, W] = useState(""),
    [msg, M] = useState(""),
    [pending, B] = useState(false),
    [token, K] = useState("");
  const field = (key: string, v: any) => P((o) => ({ ...o, [key]: v }));
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    B(true);
    M("");
    try {
      if (tab === "profile") await api("/api/profile", p, "PUT");
      else if (tab === "token") await api("/api/auth/session", { token });
      else {
        const r = await api("/api/auth/" + tab, {
          email,
          password,
          profile: p,
        });
        if (r.verify_email) {
          M("Check your email, then sign in.");
          T("login");
          return;
        }
      }
      await onDone();
      onClose();
    } catch (e) {
      M((e as Error).message);
    } finally {
      B(false);
    }
  }
  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Account and preferences"
      >
        <div className="row">
          <h2>{user ? "Your preferences" : "Your Twiggy account"}</h2>
          <button className="icon" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {!user && (
          <nav className="tabs">
            {[
              ["signup", "Sign up"],
              ["login", "Log in"],
              ["token", "Use token"],
            ].map(([k, v]) => (
              <button
                key={k}
                className={tab === k ? "active" : ""}
                onClick={() => T(k)}
              >
                {v}
              </button>
            ))}
          </nav>
        )}
        <form onSubmit={submit}>
          {(tab === "signup" || tab === "login") && (
            <>
              <label>
                Email
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => E(e.target.value)}
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  minLength={8}
                  required
                  value={password}
                  onChange={(e) => W(e.target.value)}
                />
              </label>
            </>
          )}
          {tab === "token" && (
            <label>
              Bearer token
              <input
                type="password"
                required
                value={token}
                onChange={(e) => K(e.target.value)}
              />
            </label>
          )}
          {(tab === "profile" || tab === "signup") && (
            <>
              <div className="fields">
                <label>
                  City
                  <select
                    value={p.city}
                    onChange={(e) =>
                      P((v) => ({
                        ...v,
                        city: e.target.value as User["city"],
                        address: "",
                        lat: undefined,
                        lng: undefined,
                      }))
                    }
                  >
                    {cities.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Diet
                  <select
                    value={p.diet}
                    onChange={(e) => field("diet", e.target.value)}
                  >
                    {["veg", "jain", "eggetarian", "nonveg"].map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                Default budget (₹)
                <input
                  type="number"
                  min="1"
                  required
                  value={p.budget}
                  onChange={(e) => field("budget", Number(e.target.value))}
                />
              </label>
              <label>
                Delivery address
                <input
                  value={p.address}
                  onChange={(e) => field("address", e.target.value)}
                  placeholder="Building, street, area"
                />
              </label>
              <div className="fields">
                {(["lat", "lng"] as const).map((k) => (
                  <label key={k}>
                    {k === "lat" ? "Latitude" : "Longitude"}
                    <input
                      type="number"
                      step="any"
                      value={p[k] ?? ""}
                      onChange={(e) =>
                        field(
                          k,
                          e.target.value === ""
                            ? undefined
                            : Number(e.target.value),
                        )
                      }
                    />
                  </label>
                ))}
              </div>
              <small>
                ETA uses the city reference point until you enter coordinates.
              </small>
              <fieldset>
                <legend>Exclude allergens</legend>
                <div className="chips">
                  {(
                    [
                      "peanut",
                      "tree_nut",
                      "egg",
                      "soy",
                      "shellfish",
                      "dairy",
                      "gluten",
                    ] as const
                  ).map((a) => (
                    <label key={a}>
                      <input
                        type="checkbox"
                        checked={p.allergens.includes(a)}
                        onChange={(e) =>
                          field(
                            "allergens",
                            e.target.checked
                              ? [...p.allergens, a]
                              : p.allergens.filter((v) => v !== a),
                          )
                        }
                      />
                      {brief(a)}
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}
          {msg && <p role="alert">{msg}</p>}
          <button className="primary wide" disabled={pending}>
            {tab === "profile"
              ? "Save preferences"
              : tab === "signup"
                ? "Create account"
                : "Sign in"}
          </button>
        </form>
        {user && (
          <button
            className="plain"
            onClick={async () => {
              await api("/api/auth/logout", {});
              location.href = "/";
            }}
          >
            Sign out
          </button>
        )}
      </section>
    </div>
  );
}
function mealIdea() {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(new Date()),
  );
  const meal =
    hour < 6
      ? "Late-night bite"
      : hour < 11
        ? "Breakfast"
        : hour < 16
          ? "Lunch"
          : hour < 19
            ? "Evening snack"
            : "Dinner";
  return [
    "03",
    meal + " ideas",
    "Show me light " + meal.toLowerCase() + " options",
    "leaf",
  ];
}
const ideas = [
  [
    "01",
    "Turn up the heat",
    "Spicy vegetarian under ₹300, no peanuts, within 30 minutes",
    "chilli",
  ],
  ["02", "Something sweet", "Find a dessert under ₹150", "sweet"],
  mealIdea(),
];
function App() {
  const [invite, setInvite] = useState("");
  const groupId = new URLSearchParams(location.hash.slice(1)).get("group");
  const [group, setGroup] = useState<{
    version: number;
    dishes: Dish[];
    restaurant: string;
  } | null>(null);
  const [user, U] = useState<User | null>(null),
    [cart, C] = useState<Cart | null>(null),
    [orders, O] = useState<Order[]>([]),
    [screen, S] = useState("Genie"),
    [modal, M] = useState(false),
    [input, I] = useState(""),
    [busy, B] = useState(false),
    [messages, Q] = useState<Bubble[]>([]),
    [notice, N] = useState(""),
    [orderUpdate, OU] = useState(""),
    [approval, A] = useState<any>(null),
    [speak, SP] = useState(false);
  const initializing = useRef<Promise<void> | null>(null),
    end = useRef<HTMLDivElement>(null),
    working = useRef(false);
  async function refresh() {
    const [b, o] = await Promise.all([
      commerce("view_cart"),
      api("/api/orders"),
    ]);
    C(b);
    O(o.orders);
  }
  async function load() {
    const p = await api("/api/profile");
    U(p);
    await refresh();
  }
  useEffect(() => {
    void load().catch(() => {});
  }, []);
  useEffect(() => {
    if (!user) return;
    const events = new EventSource("/api/events");
    let prev = "";
    events.onmessage = (e) => {
      const d = JSON.parse(e.data);
      const sig = JSON.stringify(d.orders);
      if (prev && prev !== sig && d.orders.length)
        OU(
          "Order " +
            d.orders[0].order_id.slice(0, 6) +
            " · " +
            brief(d.orders[0].status),
        );
      prev = sig;
      void refresh().catch(() => {});
    };
    const id = new URLSearchParams(location.search).get("approve");
    if (id)
      void api("/api/approval/" + id)
        .then((q) => A({ ...q, id }))
        .catch((e) => N(e.message));
    return () => events.close();
  }, [user?.city, !!user]);
  useEffect(() => {
    if (messages.length) end.current?.scrollIntoView({ block: "nearest" });
  }, [messages]);
  async function ensure() {
    if (user) return;
    if (!initializing.current)
      initializing.current = (async () => {
        const { token } = await api("/api/eval/token", empty);
        await api("/api/auth/session", { token });
        await load();
      })().finally(() => {
        initializing.current = null;
      });
    await initializing.current;
  }
  function modify(f: (b: Bubble) => Bubble) {
    Q((m) => [...m.slice(0, -1), f(m[m.length - 1])]);
  }
  async function send(raw: string) {
    const message = raw.trim();
    if (!message || working.current) return;
    working.current = true;
    B(true);
    I("");
    N("");
    S("Genie");
    Q((m) => [
      ...m,
      { role: "user", text: message },
      { role: "genie", text: "", traces: [] },
    ]);
    try {
      await ensure();
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
      });
      if (!r.ok) throw Error((await r.json()).message);
      const rd = r.body!.getReader(),
        dec = new TextDecoder();
      let tail = "";
      for (;;) {
        const { value, done } = await rd.read();
        if (done) break;
        tail += dec.decode(value, { stream: true });
        const lines = tail.split("\n");
        tail = lines.pop()!;
        for (const l of lines) {
          if (!l) continue;
          const e = JSON.parse(l);
          if (e.type === "text" || e.type === "error") {
            const text = e.text ?? e.message;
            modify((b) => ({ ...b, text: b.text + text }));
            if (speak && "speechSynthesis" in window)
              speechSynthesis.speak(new SpeechSynthesisUtterance(text));
          }
          if(e.type==="fallback") modify(b=>({...b,traces:[...(b.traces??[]),e.from+" unavailable · switching to "+e.to]}));
          if (e.type === "tool" && e.stage === "end")
            modify((b) => ({
              ...b,
              traces: [
                ...(b.traces ?? []),
                brief(e.name) + " · " + (e.ok ? e.ms + " ms" : "declined"),
              ],
            }));
          if (e.type === "choices") modify((b) => ({ ...b, choices: e.items }));
          if (e.type === "preview") modify((b) => ({ ...b, preview: e.cart }));
          if (e.type === "high_approval")
            modify((b) => ({
              ...b,
              high: { confirmation_id: e.confirmation_id, total: e.total },
            }));
        }
      }
      await refresh();
    } catch (e) {
      modify((b) => ({ ...b, text: (e as Error).message }));
    } finally {
      working.current = false;
      B(false);
    }
  }
  async function edit(id: string, operation: string, quantity = 1) {
    try {
      await ensure();
      await commerce("add_to_cart", { dish_id: id, operation, quantity });
      await refresh();
    } catch (e) {
      N((e as Error).message);
    }
  }
  async function approve(id: string, total: number, place: boolean) {
    try {
      await api("/api/approval/" + id, { total });
      A(null);
      if (place) await send("yes");
      else N("Amount approved. Return to your assistant to place the order.");
    } catch (e) {
      N((e as Error).message);
    }
  }
  function voice() {
    const Rec =
      (window as any).SpeechRecognition ??
      (window as any).webkitSpeechRecognition;
    if (!Rec) {
      N("Speech input is unavailable in this browser. Type your order below.");
      return;
    }
    const rec = new Rec();
    rec.lang = "en-IN";
    rec.onresult = (e: any) => I(e.results[0][0].transcript);
    rec.onerror = () =>
      N("Speech input could not start. Check microphone permission.");
    rec.start();
  }
  return (
    <>
      <header>
        <div className="bar">
          <Brand />
          <nav>
            {["Genie", "Orders"].map((k) => (
              <button
                className={screen === k ? "current" : ""}
                key={k}
                onClick={() => S(k)}
              >
                {k}
              </button>
            ))}
          </nav>
          <button className="account" onClick={() => M(true)}>
            {user ? "Preferences" : "Sign in"} <span>↗</span>
          </button>
        </div>
      </header>
      <main>
        <div className="location">
          <span className="pin">●</span> Delivering in{" "}
          <button onClick={() => M(true)}>{user?.city ?? "Bengaluru"} ⌄</button>
        </div>
        {groupId && (
          <section className="notice">
            <h2>Group order</h2>
            {group ? (
              <>
                <p>
                  Add a dish from {group.restaurant}. The host reviews and
                  places the order.
                </p>
                {group.dishes.map((d) => (
                  <button
                    key={d.id}
                    onClick={async () => {
                      try {
                        const g = await api("/api/groups/" + groupId, {
                          dish_id: d.id,
                          version: group.version,
                        });
                        setGroup(g);
                        N(d.name + " added to the group cart.");
                      } catch (e) {
                        N((e as Error).message);
                        setGroup(null);
                      }
                    }}
                  >
                    {d.name} · {rupees(d.price)} ＋
                  </button>
                ))}
                {!group.dishes.length && (
                  <p>No matching dishes fit the remaining budget.</p>
                )}
              </>
            ) : (
              <button
                onClick={async () => {
                  try {
                    await ensure();
                    setGroup(await api("/api/groups/" + groupId));
                  } catch (e) {
                    N((e as Error).message);
                  }
                }}
              >
                View eligible dishes
              </button>
            )}
          </section>
        )}
        {notice && (
          <div role="alert" className="notice">
            {notice}
            <button onClick={() => N("")}>×</button>
          </div>
        )}
        {new URLSearchParams(location.search).has("approve") && !user && (
          <div className="notice">
            Sign in with the account that created the preview to review the
            amount.<button onClick={() => M(true)}>Sign in</button>
          </div>
        )}
        {approval && (
          <section className="notice">
            <Preview b={approval.cart} />
            <button
              onClick={() => approve(approval.id, approval.cart.total, false)}
            >
              Approve {rupees(approval.cart.total)}
            </button>
          </section>
        )}
        <div className="layout">
          <section className="workspace">
            {screen === "Genie" ? (
              <>
                <section className="hero">
                  <div className="hero-text">
                    <div className="over">
                      <i /> TWIGGY GENIE
                    </div>
                    <h1>
                      What sounds
                      <br />
                      <em>good today?</em>
                    </h1>
                    <p>
                      Tell me what you’re craving. I’ll check the menu,
                      <br className="desktop" /> your preferences and the
                      delivery time.
                    </p>
                  </div>
                  <div aria-hidden="true" className="art">
                    <div className="plate">
                      <div className="food"></div>
                      <i />
                      <i />
                      <i />
                    </div>
                    <span className="herb">❧</span>
                  </div>
                </section>
                {!messages.length && (
                  <section className="ideas">
                    <h2>Start with a craving</h2>
                    <div className="cards">
                      {ideas.map(([, title, prompt, style]) => (
                        <button
                          key={title}
                          onClick={() => send(prompt)}
                          className={"idea " + style}
                        >
                          <span className="articon" aria-hidden="true">
                            {style === "chilli"
                              ? "🌶"
                              : style === "sweet"
                                ? "🍨"
                                : "🌿"}
                          </span>
                          <strong>{title}</strong>
                          <small>{prompt}</small>
                          <span className="arrow">↗</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                <div className="conversation" aria-live="polite">
                  {messages.map((m, i) => (
                    <article className={"bubble " + m.role} key={i}>
                      <small>{m.role === "user" ? "You" : "✳ Genie"}</small>
                      {!!m.traces?.length && (
                        <details>
                          <summary>
                            {m.traces.length} tool{" "}
                            {m.traces.length === 1 ? "call" : "calls"}
                          </summary>
                          {m.traces.map((t, j) => (
                            <code key={j}>{t}</code>
                          ))}
                        </details>
                      )}
                      {m.preview && <Preview b={m.preview} />}
                      <p>{m.text || "Checking your request…"}</p>
                      {m.choices?.map((d) => (
                        <button
                          className="choice"
                          key={d.id}
                          disabled={busy}
                          onClick={() => send("add " + d.id)}
                        >
                          {d.name} · {rupees(d.price)} ＋
                        </button>
                      ))}
                      {i === messages.length - 1 && !busy && m.preview && (
                        <button className="primary" onClick={() => send("yes")}>
                          Yes, place order
                        </button>
                      )}
                      {i === messages.length - 1 && m.high && (
                        <button
                          className="primary"
                          onClick={() =>
                            approve(
                              m.high!.confirmation_id,
                              m.high!.total,
                              true,
                            )
                          }
                        >
                          Approve {rupees(m.high.total)}
                        </button>
                      )}
                    </article>
                  ))}
                  {orderUpdate && (
                    <p className="update" aria-live="polite">
                      {orderUpdate}
                    </p>
                  )}
                  <div ref={end} />
                </div>
                <form
                  className="composer"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send(input);
                  }}
                >
                  <label htmlFor="msg">Message Genie</label>
                  <textarea
                    id="msg"
                    placeholder="Something spicy under ₹300, no peanuts…"
                    value={input}
                    onChange={(e) => I(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void send(input);
                      }
                    }}
                  />
                  <div className="row">
                    <div>
                      <button type="button" className="plain" onClick={voice}>
                        Mic
                      </button>
                      <button
                        type="button"
                        aria-pressed={speak}
                        className="plain"
                        onClick={() => SP((v) => !v)}
                      >
                        Read aloud {speak ? "on" : "off"}
                      </button>
                    </div>
                    <button
                      className="primary"
                      disabled={busy || !input.trim()}
                    >
                      {busy ? "Working…" : "Send ↑"}
                    </button>
                  </div>
                </form>
                {user && (
                  <p className="mode">
                    {user.agent === "local"
                      ? "Local ordering assistant"
                      : user.agent === "nemotron" ? "Nemotron ordering assistant" : "Gemini ordering assistant"}
                  </p>
                )}
              </>
            ) : (
              <section className="history">
                <div className="over">TWIGGY</div>
                <h1>Your orders</h1>
                {!orders.length ? (
                  <p>No orders yet. Your first meal will appear here.</p>
                ) : (
                  orders.map((o) => (
                    <article key={o.order_id}>
                      <div className="row">
                        <strong>{brief(o.status)}</strong>
                        <small>#{o.order_id.slice(0, 8)}</small>
                      </div>
                      <Preview b={o.cart} />
                      {["PLACED", "ACCEPTED"].includes(o.status) && (
                        <button
                          onClick={async () => {
                            try {
                              await commerce("cancel_order", {
                                order_id: o.order_id,
                              });
                              await refresh();
                            } catch (e) {
                              N((e as Error).message);
                            }
                          }}
                        >
                          Cancel order
                        </button>
                      )}
                    </article>
                  ))
                )}
              </section>
            )}
          </section>
          <aside>
            <div className="asidehead">
              <h2>Your cart</h2>
              <span>
                {cart?.items.reduce((s, l) => s + l.quantity, 0) ?? 0} items
              </span>
            </div>
            {cart?.items.length ? (
              <>
                {cart.items.map((l) => (
                  <section className="line" key={l.dish.id}>
                    <strong>{l.dish.name}</strong>
                    <div className="row">
                      <div className="step">
                        <button
                          aria-label={"Decrease " + l.dish.name}
                          onClick={() =>
                            edit(
                              l.dish.id,
                              l.quantity === 1 ? "remove" : "set",
                              Math.max(1, l.quantity - 1),
                            )
                          }
                        >
                          −
                        </button>
                        {l.quantity}
                        <button
                          aria-label={"Increase " + l.dish.name}
                          onClick={() => edit(l.dish.id, "set", l.quantity + 1)}
                        >
                          +
                        </button>
                      </div>
                      <b>{rupees(l.quantity * l.dish.price)}</b>
                    </div>
                  </section>
                ))}
                <div className="row total">
                  <b>Total</b>
                  <b>{rupees(cart.total)}</b>
                </div>
                <button
                  disabled={busy}
                  className="primary wide"
                  onClick={() => send("preview order")}
                >
                  Review order
                </button>
                <button
                  className="plain"
                  onClick={async () => {
                    try {
                      const result = await api("/api/groups", {});
                      setInvite(location.origin + "/#group=" + result.id);
                    } catch (e) {
                      N((e as Error).message);
                    }
                  }}
                >
                  Invite friends
                </button>
                {invite && (
                  <div className="pref">
                    <label>
                      Share this group link
                      <input
                        readOnly
                        value={invite}
                        onFocus={(e) => e.target.select()}
                      />
                    </label>
                    <button
                      onClick={async () => {
                        try {
                          await api("/api/groups", {}, "DELETE");
                          setInvite("");
                          N("Group link closed.");
                        } catch (e) {
                          N((e as Error).message);
                        }
                      }}
                    >
                      Close link
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="empty">
                <span className="bag" aria-hidden="true">
                  ▤
                </span>
                <h3>Your cart is empty</h3>
                <p>Ask Genie for a meal to get started.</p>
              </div>
            )}
            <div className="pref">
              <div className="row">
                <strong>Meal preferences</strong>
                <button
                  onClick={async () => {
                    try {
                      await ensure();
                      M(true);
                    } catch (e) {
                      N((e as Error).message);
                    }
                  }}
                >
                  Edit
                </button>
              </div>
              <div className="chips">
                <span>◉ {user?.diet ?? "veg"}</span>
                <span>Up to {rupees(user?.budget ?? 500)}</span>
                {user?.allergens.map((a) => (
                  <span key={a}>No {brief(a)}</span>
                ))}
              </div>
            </div>
          </aside>
        </div>
      </main>
      {modal && <Account user={user} onDone={load} onClose={() => M(false)} />}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
