/**
 * Type definitions for wildfire data from NIFC ArcGIS services
 */

/**
 * Fire perimeter feature attributes from NIFC WFIGS
 */
export interface FirePerimeterAttributes {
  // Incident identification
  poly_IncidentName: string; // Fire name
  attr_IncidentName?: string; // Alternate incident identifier
  attr_IncidentTypeCategory?: string; // WF=Wildfire, CX=Incident Complex, RX=Prescribed Fire

  // Acreage data
  poly_GISAcres?: number | null; // GIS-calculated acres
  attr_FinalAcres?: number | null; // Final incident acreage
  attr_CalculatedAcres?: number | null; // Calculated size metric
  attr_IncidentSize?: number | null; // Reported incident acreage; can disagree with the mapped size

  // Containment & status
  attr_PercentContained?: number; // Containment percentage (0-100)
  attr_ContainmentDateTime?: number; // Containment timestamp (epoch ms)
  poly_FeatureStatus?: string; // Approval status
  attr_FireDiscoveryDateTime?: number | null; // Discovery timestamp (epoch ms)

  // Link to the incident-location layer (a perimeter and its incident point share an IRWIN id)
  attr_IrwinID?: string | null;
  poly_IRWINID?: string | null;

  // Location
  attr_InitialLatitude?: number | null; // Fire origin latitude (null on live rows)
  attr_InitialLongitude?: number | null; // Fire origin longitude (null on live rows)
  attr_POOState?: string; // Place of origin - State
  attr_POOCounty?: string; // Place of origin - County
  attr_POOCity?: string; // Place of origin - City

  // Geometry properties
  Shape__Area?: number; // Calculated polygon area
  Shape__Length?: number; // Perimeter length

  // Object ID (unique identifier)
  OBJECTID?: number;
}

/**
 * ArcGIS polygon geometry
 */
export interface ArcGISPolygonGeometry {
  rings: number[][][]; // Array of rings, each ring is array of [x, y] coordinate pairs
  spatialReference?: {
    wkid: number; // Well-known ID (e.g., 4326 for WGS84)
    latestWkid?: number;
  };
}

/**
 * Fire perimeter feature from NIFC ArcGIS REST API
 */
export interface FirePerimeterFeature {
  attributes: FirePerimeterAttributes;
  /** Read through `distanceToPerimeterKm`, which narrows the rings itself. */
  geometry?: ArcGISPolygonGeometry;
}

/**
 * Response from NIFC ArcGIS query endpoint
 */
export interface NIFCQueryResponse {
  objectIdFieldName?: string;
  globalIdFieldName?: string;
  geometryType?: string;
  spatialReference?: {
    wkid: number;
    latestWkid?: number;
  };
  fields?: Array<{
    name: string;
    type: string;
    alias: string;
    sqlType?: string;
    domain?: unknown;
    defaultValue?: unknown;
  }>;
  features: FirePerimeterFeature[];
  exceededTransferLimit?: boolean;
}

/**
 * Processed wildfire information for display
 */
export interface WildfireInfo {
  name: string;
  /**
   * Km from the query location to the fire, on the basis `distanceBasis`
   * names, or `null` when NIFC published neither a usable perimeter nor a
   * usable point of origin. `null` means "unlocated", not zero and not far:
   * an unknown distance is not evidence of distance.
   */
  distance: number | null;
  /** What `distance` was measured to. */
  distanceBasis: 'perimeter' | 'origin' | 'unlocated';
  /** Acres, or `null` when NIFC published no size greater than zero ("not reported"). */
  acres: number | null;
  /**
   * The largest usable size NIFC published for this fire, mapped or reported, or `null` when there
   * is none. The long-unreported rule tests it, so a small figure cannot hide a large fire. It is
   * not printed as such: the size shown is `acres`, or `differingAcres`.
   */
  largestAcres: number | null;
  /** The mapped and the reported size, set only when one is more than a tenth above the other: both are then shown. */
  differingAcres?: { mapped: number; reported: number };
  /**
   * Containment percentage 0-100, or `null` when NIFC published no usable
   * containment for this incident. `null` means "not reported", not
   * "missing" and not "zero": `0` is a real reading (a new fire is 0%
   * contained) and both encodings occur live.
   */
  containment: number | null;
  /** Discovery date, or `null` when NIFC published no usable timestamp ("not reported"). */
  discoveryDate: Date | null;
  /** Reported point of origin; set only when both coordinates are usable. */
  latitude?: number;
  longitude?: number;
  state?: string;
  county?: string;
  city?: string;
  /**
   * From the outline's category and the incident list (`outlineFireType`). `Unknown` means neither
   * gave a known type; the Safety Assessment treats it as a wildfire.
   */
  type: 'Wildfire' | 'Prescribed Fire' | 'Unknown';
  /** Set only on an incident complex (`CX`): several fires managed as one, counted as a wildfire. */
  isComplex?: true;
  /** Set only when the outline says prescribed burn and the incident list says wildfire or complex. */
  overridesBurn?: true;
  status: string;
}

/**
 * Incident-location layer (WFIGS_Incident_Locations_Current) attributes. Every field of a
 * third-party response is optional and may be null.
 */
export interface IncidentLocationAttributes {
  IrwinID?: string | null;
  IncidentName?: string | null;
  IncidentTypeCategory?: string | null; // WF, CX, RX, ... (RX is left out by the query)
  IncidentSize?: number | null; // acres; null until a size is reported
  PercentContained?: number | null;
  FireDiscoveryDateTime?: number | null; // epoch ms
  InitialLatitude?: number | null;
  InitialLongitude?: number | null;
}

/**
 * One incident point. Geometry is requested in WGS84 (`outSR=4326`): x is longitude, y is latitude.
 */
export interface IncidentLocationFeature {
  attributes?: IncidentLocationAttributes;
  geometry?: { x?: number | null; y?: number | null };
}

/**
 * Response from the incident-location query endpoint
 */
export interface NIFCIncidentResponse {
  features: IncidentLocationFeature[];
  exceededTransferLimit?: boolean;
}
