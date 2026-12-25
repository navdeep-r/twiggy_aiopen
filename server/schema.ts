import { z } from "zod";

export const cities = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
] as const;
export const diets = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const allergens = [
  "peanut",
  "tree_nut",
  "soy",
  "shellfish",
  "dairy",
  "gluten",
  "egg",
] as const;
const aliases: Record<string, string> = {
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  "tree nuts": "tree_nut",
  "tree nut": "tree_nut",
  tree_nuts: "tree_nut",
  eggs: "egg",
  milk: "dairy",
  soya: "soy",
};
export const allergy = z
  .string()
  .transform((s) => aliases[s.trim().toLowerCase()] ?? s.trim().toLowerCase())
  .pipe(z.enum(allergens));
export const diet = z.enum(diets);
export const profileSchema = z
  .object({
    city: z
      .string()
      .transform(
        (s) =>
          cities.find((c) => c.toLowerCase() === s.trim().toLowerCase()) ?? s,
      )
      .pipe(z.enum(cities)),
    diet,
    allergens: z.array(allergy).default([]),
    budget: z.number().positive().max(100000).default(500),
    address: z.string().trim().max(300).default(""),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .refine(
    (p) => (p.lat === undefined) === (p.lng === undefined),
    "Provide both coordinates",
  );
export type Profile = z.infer<typeof profileSchema>;
export const constraints = z.object({
  diet: diet.optional(),
  allergens: z.array(allergy).optional(),
  max_total: z.number().nonnegative().optional(),
  max_eta: z.number().int().positive().optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
});
export type Limits = z.infer<typeof constraints>;
export const dishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  rating: z.number(),
  eta_minutes: z.number(),
});
export type Dish = z.infer<typeof dishSchema>;
export const restaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  is_open: z.boolean(),
  open_hours: z.string(),
  price_band: z.number(),
  matches: z.array(dishSchema),
});
export const cartSchema = z.object({
  version: z.number(),
  items: z.array(z.object({ dish: dishSchema, quantity: z.number() })),
  total: z.number(),
  eta_minutes: z.number(),
  address: z.string(),
  constraints,
  restaurant_id: z.string().nullable(),
});
export type Cart = z.infer<typeof cartSchema>;
export const quoteSchema = z.object({
  confirmation_id: z.string(),
  expires_at: z.string(),
  cart: cartSchema,
  requires_second_approval: z.boolean(),
});
export const statuses = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export const orderSchema = z.object({
  order_id: z.string(),
  status: z.enum(statuses),
  cart: cartSchema,
  created_at: z.string(),
  events: z.array(z.object({ status: z.enum(statuses), at: z.string() })),
});
export class Fault extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export function reject(code: string, message: string, status = 400): never {
  throw new Fault(code, message, status);
}
export const orderId = z.object({ order_id: z.string().uuid() });
export const addSchema = z.object({
  dish_id: z.string(),
  quantity: z.number().int().min(1).max(100).default(1),
  operation: z.enum(["add", "set", "remove", "swap"]).default("add"),
  replace_dish_id: z.string().optional(),
  constraints: constraints.optional(),
});
export const searchSchema = constraints.extend({
  query: z.string().max(120).optional(),
  restaurant_name: z.string().max(100).optional(),
  cuisine: z.string().max(80).optional(),
  restaurant_id: z.string().optional(),
  max_price: z.number().nonnegative().optional(),
  min_rating: z.number().min(0).max(5).optional(),
  veg: z.boolean().optional(),
  quantity: z.number().int().min(1).max(100).default(1),
  limit: z.number().int().min(1).max(120).default(8),
});
