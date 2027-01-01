import type { ToolInfo } from "../mcp/connect.js";
import { mulberry32, shuffle, tokenize } from "../util.js";

const t = (name: string, description: string, ...params: string[]): ToolInfo => ({
  name,
  description,
  inputSchema: { type: "object", properties: Object.fromEntries(params.map((p) => [p, { type: "string" }])), required: params },
});

/** Plausible tools from unrelated everyday domains, described as well as a good MCP server would. */
const POOL: readonly ToolInfo[] = [
  t("get_weather_forecast", "Get the weather forecast for a city over the next seven days.", "city"),
  t("convert_currency", "Convert an amount of money from one currency to another at today's rate.", "amount", "from", "to"),
  t("play_song", "Play a song or album on the connected speaker.", "title"),
  t("book_flight", "Book an airline ticket between two airports on a given date.", "origin", "destination", "date"),
  t("translate_text", "Translate a passage of text into another language.", "text", "language"),
  t("get_recipe", "Get a cooking recipe for a dish, with ingredients and steps.", "dish"),
  t("set_thermostat", "Set the target temperature of the home thermostat.", "temperature"),
  t("track_parcel", "Show where a parcel is, given its courier tracking code.", "tracking_code"),
  t("get_stock_quote", "Get the latest share price for a ticker symbol.", "ticker"),
  t("reserve_restaurant", "Reserve a table at a restaurant for a party.", "restaurant", "time", "party_size"),
  t("log_workout", "Record a gym workout with its exercises and duration.", "exercise", "minutes"),
  t("get_driving_route", "Get driving directions between two street addresses.", "start", "end"),
  t("generate_qr_code", "Generate a QR code image that encodes a URL.", "url"),
  t("get_horoscope", "Get today's horoscope for a zodiac sign.", "sign"),
  t("water_plants", "Turn on the garden irrigation for a zone.", "zone"),
  t("resize_photo", "Resize a photo to the given width and height in pixels.", "photo", "width", "height"),
  t("get_movie_showtimes", "Get cinema showtimes for a film near a location.", "film", "location"),
  t("calculate_mortgage", "Calculate the monthly mortgage payment for a house loan.", "principal", "rate", "years"),
  t("get_tide_times", "Get high and low tide times for a beach.", "beach"),
  t("start_vacuum", "Start the robot vacuum in a room.", "room"),
  t("get_sports_score", "Get the final score of a football or basketball match.", "team"),
  t("lock_front_door", "Lock the smart lock on the front door."),
  t("get_air_quality", "Get the current air quality index for a city.", "city"),
  t("order_groceries", "Order groceries for home delivery from a shopping basket.", "basket"),
  t("tune_guitar", "Play reference pitches for tuning a guitar string.", "string"),
];

// Verbs every server uses; sharing one of these does not make two tools related.
const GENERIC = new Set(["get", "set", "start", "order", "log", "text", "time", "name", "create", "send", "give", "show", "current", "latest"]);
const words = (s: string) => tokenize(s).filter((w) => !GENERIC.has(w));

/** Built-in distractors that share no subject word with your tools, so none could be a correct answer by accident. */
export function irrelevantTools(tools: ToolInfo[]): ToolInfo[] {
  const taken = new Set(tools.flatMap((x) => [...words(x.name), ...words(x.description)]));
  return POOL.filter((d) => !words(d.name).some((w) => taken.has(w)));
}

/** Insert `extra` at seeded positions, leaving the real tools in their original relative order. */
export function insertDistractors(ordered: ToolInfo[], extra: ToolInfo[], seed: number): ToolInfo[] {
  const rng = mulberry32(seed);
  const out = ordered.slice();
  for (const d of shuffle(extra, rng)) out.splice(Math.floor(rng() * (out.length + 1)), 0, d);
  return out;
}
