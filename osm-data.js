// 4. OpenStreetMap Data Storage

let crossingMarkers = L.layerGroup().addTo(map);

let safetyData = {
  crossings: [],
  pedestrianWays: [],
  sidewalks: [],
  streetlights: [],
  litWays: [],
  majorRoads: []
};


// 5. Distance and Coverage Measurements

function distanceToLine(point, geometry) {
  if (!geometry || geometry.length < 2) {
    return Infinity;
  }

  let shortestDistance = Infinity;

  for (let i = 0; i < geometry.length - 1; i++) {
    const start = L.latLng(geometry[i].lat, geometry[i].lon);
    const end = L.latLng(geometry[i + 1].lat, geometry[i + 1].lon);

    const p = map.options.crs.project(point);
    const a = map.options.crs.project(start);
    const b = map.options.crs.project(end);

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;

    let t = lengthSquared === 0
      ? 0
      : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared;

    t = Math.max(0, Math.min(1, t));

    const closest = L.point(
      a.x + t * dx,
      a.y + t * dy
    );

    shortestDistance = Math.min(
      shortestDistance,
      p.distanceTo(closest)
    );
  }

  return shortestDistance;
}

function measureRouteCoverage(routeCoordinates, isSupported) {
  const samplePoints = sampleRouteCoordinates(routeCoordinates, 50);
  let supportedPoints = 0;

  samplePoints.forEach(point => {
    if (isSupported(point)) {
      supportedPoints++;
    }
  });

  return {
    coveragePercent: samplePoints.length > 0
      ? Math.round((supportedPoints / samplePoints.length) * 100)
      : 0,
    checkedPoints: samplePoints.length,
    supportedPoints
  };
}

function measurePedestrianCoverage(routeCoordinates) {
  return measureRouteCoverage(routeCoordinates, point =>
    safetyData.pedestrianWays.some(way =>
      distanceToLine(point, way.geometry) <= 20
    ) ||
    safetyData.sidewalks.some(way =>
      distanceToLine(point, way.geometry) <= 20
    )
  );
}

function measureLightingCoverage(routeCoordinates) {
  return measureRouteCoverage(routeCoordinates, point =>
    safetyData.streetlights.some(light =>
      map.distance(point, L.latLng(light.lat, light.lon)) <= 20
    ) ||
    safetyData.litWays.some(way =>
      distanceToLine(point, way.geometry) <= 20
    )
  );
}

function measureMajorRoadExposure(routeCoordinates) {
  return measureRouteCoverage(routeCoordinates, point =>
    safetyData.majorRoads.some(way =>
      distanceToLine(point, way.geometry) <= 20
    )
  );
}

// 6. Load and Organize OpenStreetMap Data

const OVERPASS_SERVERS = [
  "https://maps.vk.com/osm/tools/overpass/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];

async function fetchOverpass(query, signal) {
  const failures = [];

  for (const url of OVERPASS_SERVERS) {
    let timeoutId;
    let controller;
    const abortRequest = () => controller.abort();

    try {
      controller = new AbortController();
      if (signal) {
        if (signal.aborted) {
          controller.abort();
        } else {
          signal.addEventListener("abort", abortRequest, { once: true });
        }
      }
      timeoutId = setTimeout(() => controller.abort(), 35000);

      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"
        },
        body: new URLSearchParams({ data: query }).toString(),
        signal: controller.signal
      });

      const text = await response.text();
      if (!response.ok) {
        const statusMessage = response.status === 429
          ? "HTTP 429 (rate limited)"
          : "HTTP " + response.status;
        const detail = text
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 200);
        throw new Error(detail ? statusMessage + ": " + detail : statusMessage);
      }

      const responseBody = text.replace(/^\uFEFF/, "").trim();
      if (responseBody.startsWith("<")) {
        const message = responseBody
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 300);
        throw new Error("Server returned HTML/XML: " + message);
      }

      let data;
      try {
        data = JSON.parse(responseBody);
      } catch (error) {
        throw new Error("Server returned invalid JSON: " + error.message);
      }

      if (typeof data.remark === "string" && data.remark.trim()) {
        throw new Error("Overpass query error: " + data.remark);
      }
      if (!Array.isArray(data.elements)) {
        throw new Error("JSON response does not contain an elements array");
      }
      return data;
    } catch (error) {
      if (signal && signal.aborted) {
        throw error;
      }
      const message = error.name === "AbortError"
        ? "Request timed out after 35 seconds"
        : error.message;
      failures.push(url + ": " + message);
      console.warn("Overpass server failed:", url, message);
    } finally {
      clearTimeout(timeoutId);
      if (signal) {
        signal.removeEventListener("abort", abortRequest);
      }
    }
  }
  throw new Error("All Overpass servers failed. " + failures.join(" | "));
}

function sampleRouteCoordinates(routeCoordinates, spacingMeters) {
  const sampledPoints = [routeCoordinates[0]];
  let distanceAlongRoute = 0;
  let nextSampleDistance = spacingMeters;

  for (let i = 0; i < routeCoordinates.length - 1; i++) {
    const start = routeCoordinates[i];
    const end = routeCoordinates[i + 1];
    const segmentDistance = map.distance(start, end);

    while (
      segmentDistance > 0 &&
      distanceAlongRoute + segmentDistance >= nextSampleDistance
    ) {
      const fraction =
        (nextSampleDistance - distanceAlongRoute) / segmentDistance;
      sampledPoints.push(L.latLng(
        start.lat + (end.lat - start.lat) * fraction,
        start.lng + (end.lng - start.lng) * fraction
      ));
      nextSampleDistance += spacingMeters;
    }

    distanceAlongRoute += segmentDistance;
  }

  const lastPoint = routeCoordinates[routeCoordinates.length - 1];
  const lastSample = sampledPoints[sampledPoints.length - 1];
  if (lastSample.lat !== lastPoint.lat || lastSample.lng !== lastPoint.lng) {
    sampledPoints.push(lastPoint);
  }

  return sampledPoints;
}

async function loadSafetyData(routeCoordinates, signal) {
  if (!routeCoordinates || routeCoordinates.length < 2) {
    return;
  }

  crossingMarkers.clearLayers();
  document.getElementById("pedestrianValue").textContent = "—";
  document.getElementById("pedestrianBar").style.width = "0%";

  const queryPoints = sampleRouteCoordinates(routeCoordinates, 80);
  const aroundRoute = "around:65," + queryPoints
    .map(point => point.lat.toFixed(5) + "," + point.lng.toFixed(5))
    .join(",");

  const query = `
    [out:json][timeout:30];
    (
      node["highway"~"^(crossing|street_lamp)$"](${aroundRoute});
      way["highway"~"^(footway|path|pedestrian|steps)$"](${aroundRoute});
      way["sidewalk"~"^(yes|both|left|right|separate)$"](${aroundRoute});
      way["lit"="yes"](${aroundRoute});
      way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"](${aroundRoute});
    );
    out geom;
  `;

  try {
    const data = await fetchOverpass(query, signal);
    const elements = data.elements;

    safetyData.crossings = elements.filter(
      item => item.type === "node" &&
        item.tags?.highway === "crossing"
    );

    safetyData.streetlights = elements.filter(
      item => item.type === "node" &&
        item.tags?.highway === "street_lamp"
    );

    safetyData.pedestrianWays = elements.filter(
      item => item.type === "way" &&
        ["footway", "path", "pedestrian", "steps"]
          .includes(item.tags?.highway)
    );

    safetyData.sidewalks = elements.filter(
      item => item.type === "way" &&
        (
          item.tags?.footway === "sidewalk" ||
          ["yes", "both", "left", "right", "separate"]
            .includes(item.tags?.sidewalk)
        )
    );

    safetyData.litWays = elements.filter(
      item => item.type === "way" &&
        item.tags?.lit === "yes"
    );

    safetyData.majorRoads = elements.filter(
      item => item.type === "way" &&
        [
          "motorway", "trunk", "primary", "secondary", "tertiary"
        ].includes(item.tags?.highway)
    );

    crossingMarkers.clearLayers();

    safetyData.crossings.forEach(function (crossing) {
      L.circleMarker([crossing.lat, crossing.lon], {
        radius: 5,
        color: "#F06292",
        fillColor: "#F06292",
        fillOpacity: 1,
        weight: 0.5
      })
      .bindPopup("Mapped pedestrian crossing")
      .addTo(crossingMarkers);
    });

    const pedestrianCoverage = measurePedestrianCoverage(routeCoordinates);
    const lightingCoverage = measureLightingCoverage(routeCoordinates);
    const majorRoadExposure = measureMajorRoadExposure(routeCoordinates);

    console.log("Route safety coverage:", {
      pedestrian: pedestrianCoverage,
      lighting: lightingCoverage,
      majorRoadExposure
    });
    console.log("Route safety data loaded:", {
      crossings: safetyData.crossings.length,
      pedestrianWays: safetyData.pedestrianWays.length,
      sidewalks: safetyData.sidewalks.length,
      streetlights: safetyData.streetlights.length,
      litWays: safetyData.litWays.length,
      majorRoads: safetyData.majorRoads.length
    });

    return {
      crossings: safetyData.crossings.length,
      pedestrianWays: safetyData.pedestrianWays.length,
      sidewalks: safetyData.sidewalks.length,
      streetlights: safetyData.streetlights.length,
      pedestrianCoverage,
      lightingCoverage,
      majorRoadExposure
    };
  } catch (error) {
    if (signal && signal.aborted) {
      return null;
    }
    console.error("Could not load route safety data:", error);

    return null;
  }
}
