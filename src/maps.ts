import { importLibrary, setOptions } from '@googlemaps/js-api-loader';

let initialized = false;
let loadPromise: Promise<{
  Map: typeof google.maps.Map;
  AdvancedMarkerElement: typeof google.maps.marker.AdvancedMarkerElement;
  InfoWindow: typeof google.maps.InfoWindow;
  LatLngBounds: typeof google.maps.LatLngBounds;
  AutocompleteSuggestion: typeof google.maps.places.AutocompleteSuggestion;
  AutocompleteSessionToken: typeof google.maps.places.AutocompleteSessionToken;
  Polyline: typeof google.maps.Polyline;
}> | null = null;

// Register quota defense handlers early for Demo Key apps
export function installMapsQuotaDefense(): void {
  const win = window as unknown as {
    gm_authFailure?: () => void;
    __gmpQuotaHooked?: boolean;
  };
  if (win.__gmpQuotaHooked) return;
  win.__gmpQuotaHooked = true;

  win.gm_authFailure = () => {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  };

  const origError = console.error;
  console.error = (...args: unknown[]) => {
    origError.apply(console, args);
    const msg = args.map((a) => String(a)).join(' ');
    if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
  };
}

export function getMapsApiKey(): string {
  return (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
}

export async function loadGoogleMapsLibraries() {
  const apiKey = getMapsApiKey();
  if (!apiKey) {
    throw new Error('Google Maps API key is not configured yet.');
  }
  if (!initialized) {
    setOptions({
      key: apiKey,
      v: 'weekly',
      language: 'en',
      region: 'IN',
    });
    initialized = true;
  }
  if (!loadPromise) {
    loadPromise = Promise.all([
      importLibrary('maps'),
      importLibrary('marker'),
      importLibrary('places'),
      importLibrary('core'),
    ]).then(([mapsLib, markerLib, placesLib, coreLib]) => ({
      Map: mapsLib.Map,
      InfoWindow: mapsLib.InfoWindow,
      AdvancedMarkerElement: markerLib.AdvancedMarkerElement,
      AutocompleteSuggestion: placesLib.AutocompleteSuggestion,
      AutocompleteSessionToken: placesLib.AutocompleteSessionToken,
      LatLngBounds: coreLib.LatLngBounds,
      Polyline: mapsLib.Polyline,
    }));
  }
  return loadPromise;
}

export const INDIA_CENTER = { lat: 22.9734, lng: 78.6569 };
export const GMP_ATTRIBUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';
