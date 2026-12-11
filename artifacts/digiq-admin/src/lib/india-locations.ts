import { INDIA_STATES_AND_CITIES } from './india-cities-data';

export { INDIA_STATES_AND_CITIES };

export const DEFAULT_INDIA_STATE = 'Maharashtra';
export const DEFAULT_INDIA_CITY = 'Mumbai';

export const INDIA_STATES: readonly string[] = Object.keys(INDIA_STATES_AND_CITIES).sort((a, b) =>
  a.localeCompare(b),
);

export function getCitiesForIndiaState(state: string): readonly string[] {
  return INDIA_STATES_AND_CITIES[state] ?? [];
}

export function getDefaultCityForIndiaState(state: string): string {
  const canonicalState = resolveIndiaState(state) ?? state;
  if (canonicalState === DEFAULT_INDIA_STATE) {
    return DEFAULT_INDIA_CITY;
  }
  const cities = getCitiesForIndiaState(canonicalState);
  return cities[0] ?? '';
}

const INDIA_STATE_ALIASES: Record<string, string> = {
  'andaman & nicobar islands': 'Andaman and Nicobar Islands',
  'andaman and nicobar': 'Andaman and Nicobar Islands',
  'andaman & nicobar': 'Andaman and Nicobar Islands',
  'dadra & nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu',
  'dadra and nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu',
  'daman & diu': 'Dadra and Nagar Haveli and Daman and Diu',
  'daman and diu': 'Dadra and Nagar Haveli and Daman and Diu',
  'dadra & nagar haveli and daman & diu': 'Dadra and Nagar Haveli and Daman and Diu',
  'nct of delhi': 'Delhi',
  'new delhi': 'Delhi',
  'jammu & kashmir': 'Jammu and Kashmir',
  orissa: 'Odisha',
  pondicherry: 'Puducherry',
  uttaranchal: 'Uttarakhand',
};

const INDIA_CITY_ALIASES: Record<string, string> = {
  allahabad: 'Prayagraj',
  alleppey: 'Alappuzha',
  bangalore: 'Bengaluru',
  'bangalore urban': 'Bengaluru',
  'bangalore rural': 'Bengaluru',
  'bengaluru urban': 'Bengaluru',
  'bengaluru rural': 'Bengaluru',
  baroda: 'Vadodara',
  belgaum: 'Belagavi',
  bellary: 'Ballari',
  bijapur: 'Vijayapura',
  bombay: 'Mumbai',
  'mumbai suburban': 'Mumbai',
  'mumbai city': 'Mumbai',
  calcutta: 'Kolkata',
  calicut: 'Kozhikode',
  cannanore: 'Kannur',
  cochin: 'Kochi',
  gulbarga: 'Kalaburagi',
  gurgaon: 'Gurugram',
  hubli: 'Hubballi',
  'hubli-dharwad': 'Hubballi',
  madras: 'Chennai',
  mangalore: 'Mangaluru',
  mysore: 'Mysuru',
  osmanabad: 'Dharashiv',
  palghat: 'Palakkad',
  pondicherry: 'Puducherry',
  quilon: 'Kollam',
  shimoga: 'Shivamogga',
  trichur: 'Thrissur',
  trichy: 'Tiruchirappalli',
  trivandrum: 'Thiruvananthapuram',
  tumkur: 'Tumakuru',
  vizag: 'Visakhapatnam',
};

const INDIA_STATE_LOOKUP = new Map<string, string>(
  INDIA_STATES.map((stateName) => [stateName.toLowerCase(), stateName]),
);

const INDIA_CITY_LOOKUP_BY_STATE = new Map<string, Map<string, string>>(
  INDIA_STATES.map((stateName) => [
    stateName,
    new Map(
      (INDIA_STATES_AND_CITIES[stateName] ?? []).map((cityName) => [
        cityName.toLowerCase(),
        cityName,
      ]),
    ),
  ]),
);

export function resolveIndiaState(rawState?: string | null): string | null {
  const trimmed = rawState?.trim();
  if (!trimmed) return null;
  if (trimmed in INDIA_STATES_AND_CITIES) return trimmed;
  const lower = trimmed.toLowerCase();
  return INDIA_STATE_LOOKUP.get(lower) ?? INDIA_STATE_ALIASES[lower] ?? null;
}

export function resolveIndiaCity(
  state: string,
  rawCity?: string | null,
  fallbackCandidates?: readonly string[],
): string | null {
  const canonicalState = resolveIndiaState(state) ?? state;
  const cityLookup = INDIA_CITY_LOOKUP_BY_STATE.get(canonicalState);
  if (!cityLookup || cityLookup.size === 0) return null;

  const candidates = [rawCity, ...(fallbackCandidates ?? [])];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    const direct = cityLookup.get(lower);
    if (direct) return direct;

    const aliased = INDIA_CITY_ALIASES[lower];
    if (aliased) {
      const aliasedMatch = cityLookup.get(aliased.toLowerCase());
      if (aliasedMatch) return aliasedMatch;
    }

    // Handle Maharashtra's Aurangabad -> Chhatrapati Sambhajinagar without affecting Bihar's Aurangabad
    if (canonicalState === 'Maharashtra' && lower === 'aurangabad') {
      const csMatch = cityLookup.get('chhatrapati sambhajinagar');
      if (csMatch) return csMatch;
    }
  }

  return null;
}

export function getIndiaStateOptions(currentState?: string | null): string[] {
  const trimmed = currentState?.trim();
  if (trimmed && !INDIA_STATES.includes(trimmed)) {
    return [trimmed, ...INDIA_STATES];
  }
  return [...INDIA_STATES];
}

export function getIndiaCityOptions(state: string, currentCity?: string | null): string[] {
  const canonicalState = resolveIndiaState(state) ?? state;
  const baseCities = getCitiesForIndiaState(canonicalState);
  const trimmed = currentCity?.trim();
  if (trimmed && !baseCities.includes(trimmed)) {
    return [trimmed, ...baseCities];
  }
  return [...baseCities];
}
