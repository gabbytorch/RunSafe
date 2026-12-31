// 1. Map Setup
L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png", {
  attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
  subdomains: "abcd",
  
}).addTo(map);
//const map = L.map("map").setView([40.7, -73.6], 13);

//L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
//  attribution: "&copy; OpenStreetMap contributors"
//}).addTo(map);


// 2. Route State and History

const points = [];
const routeHistory = [[]];
let historyIndex = 0;
let restoringRoute = false;

function saveRouteState() {
  const current = points.map(point => L.latLng(point.lat, point.lng));

  routeHistory.splice(historyIndex + 1);

  routeHistory.push(current);
  historyIndex = routeHistory.length - 1;
}

function restoreRouteState(index) {
  historyIndex = index;

  points.length = 0;
  routeHistory[historyIndex].forEach(point => {
    points.push(L.latLng(point.lat, point.lng));
  });

  restoringRoute = true;
  routing.setWaypoints(points);
  restoringRoute = false;
}


// 3. Routing Control

const routing = L.Routing.control({
  waypoints: [],

  router: L.Routing.osrmv1({
    serviceUrl: "https://routing.openstreetmap.de/routed-foot/route/v1",
    profile: "driving"
  }),

  routeWhileDragging: true,
  addWaypoints: true,
  draggableWaypoints: true,

  createMarker: function (i, waypoint, n) {
    let color;

    if (i === 0) {
      color = "#22c55e";
    } else if (i === n - 1) {
      color = "#ef4444";
    } else {
      color = "#3388ff";
    }

    return L.marker(waypoint.latLng, {
      draggable: true,
      icon: L.divIcon({
        className: "",
        html: `<div style="width:18px;height:18px;background:${color};border:3px solid white;border-radius:50%;"></div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      })
    });
  },

  lineOptions: {
    styles: [{ color: "#F06292", weight: 5 }]
  }
}).addTo(map);


// 4. OpenStreetMap Data Storage

let crossingMarkers = L.layerGroup().addTo(map);

let safetyData = {
  crossings: [],
  pedestrianWays: [],
  sidewalks: [],
  roads: [],
  streetlights: [],
  lighting: []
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

function measurePedestrianCoverage(routeCoordinates) {
  let checkedPoints = 0;
  let supportedPoints = 0;

  let nextCheck = 0;
  let distanceAlongRoute = 0;

  for (let i = 0; i < routeCoordinates.length; i++) {
    if (distanceAlongRoute >= nextCheck || i === 0) {
      const point = routeCoordinates[i];
      checkedPoints++;

      const hasNearbyPath = safetyData.pedestrianWays.some(way =>
        distanceToLine(point, way.geometry) <= 20
      );

      const hasNearbySidewalk = safetyData.sidewalks.some(way =>
        distanceToLine(point, way.geometry) <= 20
      );

      if (hasNearbyPath || hasNearbySidewalk) {
        supportedPoints++;
      }

      nextCheck = distanceAlongRoute + 50;
    }

    if (i < routeCoordinates.length - 1) {
      distanceAlongRoute += map.distance(
        routeCoordinates[i],
        routeCoordinates[i + 1]
      );
    }
  }

  const coverage = checkedPoints > 0
    ? (supportedPoints / checkedPoints) * 100
    : 0;

  return {
    coveragePercent: Math.round(coverage),
    checkedPoints,
    supportedPoints
  };
}


// 6. Load and Organize OpenStreetMap Data

const OVERPASS_SERVERS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter"
];

async function fetchOverpass(query) {
  for (const url of OVERPASS_SERVERS) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"
        },
        body: new URLSearchParams({ data: query }).toString()
      });

      const text = await response.text();

      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      if (text.trim().startsWith("<")) {
        throw new Error("Server sent an error page: " + text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300));
      }

      const data = JSON.parse(text);
      if (!Array.isArray(data.elements)) {
        throw new Error("Invalid response");
      }
      return data;
    } catch (error) {
      console.warn("Overpass server failed:", url, error.message);
    }
  }
  throw new Error("All Overpass servers failed");
}

async function loadSafetyData(routeCoordinates) {
  if (!routeCoordinates || routeCoordinates.length < 2) {
    return;
  }

  const bounds = L.latLngBounds(routeCoordinates);

  const south = bounds.getSouth() - 0.0003;
  const west = bounds.getWest() - 0.0003;
  const north = bounds.getNorth() + 0.0003;
  const east = bounds.getEast() + 0.0003;

  const query = `
    [out:json][timeout:20];
    (
      node["highway"="crossing"](${south},${west},${north},${east});
      node["highway"="street_lamp"](${south},${west},${north},${east});
      way["highway"~"footway|path|pedestrian|steps"](${south},${west},${north},${east});
      way["sidewalk"~"yes|both|left|right"](${south},${west},${north},${east});
      way["lit"](${south},${west},${north},${east});
      way["highway"~"primary|secondary|tertiary|residential|service"](${south},${west},${north},${east});
    );
    out geom;
  `;

  try {
    const data = await fetchOverpass(query);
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
          ["yes", "both", "left", "right"]
            .includes(item.tags?.sidewalk)
        )
    );

    safetyData.roads = elements.filter(
      item => item.type === "way" &&
        [
          "motorway", "trunk", "primary", "secondary",
          "tertiary", "unclassified", "residential", "service"
        ].includes(item.tags?.highway)
    );

    safetyData.lighting = elements.filter(
      item => item.tags?.lit !== undefined
    );

    crossingMarkers.clearLayers();

    safetyData.crossings.forEach(function (crossing) {
      L.circleMarker([crossing.lat, crossing.lon], {
        radius: 5,
        color: "#ff69b4",
        fillColor: "#ff69b4",
        fillOpacity: 1,
        weight: 0.5
      })
      .bindPopup("Mapped pedestrian crossing")
      .addTo(crossingMarkers);
    });

    const pedestrianCoverage =
      safetyData.pedestrianWays.length > 0 ||
      safetyData.sidewalks.length > 0
        ? measurePedestrianCoverage(routeCoordinates)
        : null;

    console.log("Pedestrian coverage:", pedestrianCoverage);
    console.log("Route safety data loaded:", {
      crossings: safetyData.crossings.length,
      pedestrianWays: safetyData.pedestrianWays.length,
      sidewalks: safetyData.sidewalks.length,
      roads: safetyData.roads.length,
      streetlights: safetyData.streetlights.length,
      lightingRecords: safetyData.lighting.length
    });

    return {
      crossings: safetyData.crossings.length,
      pedestrianWays: safetyData.pedestrianWays.length,
      sidewalks: safetyData.sidewalks.length,
      streetlights: safetyData.streetlights.length,
      lightingRecords: safetyData.lighting.length,
      pedestrianCoverage
    };
  } catch (error) {
    console.error("Could not load route safety data:", error);

    return null;
  }
}


// 7. Safety Score Calculations (Demo Values)

function calculateRouteScore(metrics) {
  const pedestrianScore = metrics.pedestrianCoveragePercent;
  const lightingScore = metrics.lightingCoveragePercent;

  const roadScore = 100 - metrics.majorRoadExposurePercent;

  const score =
    pedestrianScore * 0.50 +
    lightingScore * 0.25 +
    roadScore * 0.25;

  return Math.round(score);
}

function updateDemoScore(distanceMeters) {
  const distanceMiles = distanceMeters / 1609.344;

  const metrics = {
    pedestrianCoveragePercent: Math.round(
      60 + (distanceMiles * 7) % 31
    ),
    lightingCoveragePercent: Math.round(
      50 + (distanceMiles * 11) % 41
    ),
    majorRoadExposurePercent: Math.round(
      10 + (distanceMiles * 5) % 31
    )
  };

  const score = calculateRouteScore(metrics);

  document.getElementById("safetyScore").textContent =
    score === null ? "—" : score;

  document.getElementById("lightingValue").textContent =
    metrics.lightingCoveragePercent + "%";

  document.getElementById("roadValue").textContent =
    metrics.majorRoadExposurePercent + "%";

  document.getElementById("lightingBar").style.width =
    metrics.lightingCoveragePercent + "%";

  document.getElementById("roadBar").style.width =
    metrics.majorRoadExposurePercent + "%";
}


// 8. Route Events

routing.on("waypointschanged", function (event) {
  points.length = 0;

  event.waypoints.forEach(function (waypoint) {
    if (waypoint.latLng) {
      points.push(waypoint.latLng);
    }
  });

  if (!restoringRoute) {
    saveRouteState();
  }
});

let latestRouteId = 0;
let currentRoute = null;

const scoreButton = document.getElementById("scoreRoute");
const scoreNote = document.querySelector(".score-note");
const defaultScoreNote = scoreNote ? scoreNote.textContent : "";

function setScoreNote(message) {
  if (scoreNote) {
    scoreNote.textContent = message;
  }
}

routing.on("routesfound", function (event) {
  const route = event.routes[0];
  currentRoute = route;
  latestRouteId++;
  updateDemoScore(route.summary.totalDistance);

  const distanceMiles = route.summary.totalDistance / 1609.344;
  const runningPace = 10;
  const minutes = Math.round(distanceMiles * runningPace);

  document.getElementById("routeDistance").textContent =
    distanceMiles.toFixed(2) + " mi";

  if (minutes < 60) {
    document.getElementById("routeTime").textContent =
      minutes + " min";
  } else {
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;

    document.getElementById("routeTime").textContent =
      hours + " hr " + remainingMinutes + " min";
  }

  document.getElementById("pedestrianValue").textContent = "—";
  document.getElementById("pedestrianBar").style.width = "0%";
  setScoreNote("Route changed — press Score to assess it.");
});


// 9. Map and Button Controls

map.on("click", function (event) {
  points.push(event.latlng);
  routing.setWaypoints(points);
});

document.getElementById("undoRoute").addEventListener("click", function () {
  if (historyIndex > 0) {
    restoreRouteState(historyIndex - 1);
  }
});

document.getElementById("redoRoute").addEventListener("click", function () {
  if (historyIndex < routeHistory.length - 1) {
    restoreRouteState(historyIndex + 1);
  }
});

scoreButton.addEventListener("click", async function () {
  if (!currentRoute) {
    setScoreNote("Draw a route first, then press Score.");
    return;
  }

  const routeId = latestRouteId;
  scoreButton.disabled = true;
  setScoreNote("Calculating...");

  const safetyResult = await loadSafetyData(currentRoute.coordinates);

  scoreButton.disabled = false;
  if (routeId !== latestRouteId) return;
  console.log("Safety assessment result:", safetyResult);

  if (!safetyResult) {
    document.getElementById("safetyScore").textContent = "—";
    setScoreNote("Assessment unavailable — route data could not be loaded.");
    return;
  }

  setScoreNote(defaultScoreNote);

  if (
    safetyResult.pedestrianCoverage &&
    safetyResult.pedestrianWays + safetyResult.sidewalks > 0
  ) {
    document.getElementById("pedestrianValue").textContent =
      safetyResult.pedestrianCoverage.coveragePercent + "%";

    document.getElementById("pedestrianBar").style.width =
      safetyResult.pedestrianCoverage.coveragePercent + "%";
  }
});

document.getElementById("clearRoute").addEventListener("click", function () {
  currentRoute = null;
  latestRouteId++;
  setScoreNote(defaultScoreNote);
  points.length = 0;
  routeHistory.splice(0, routeHistory.length, []);
  historyIndex = 0;
  routing.setWaypoints([]);

  document.getElementById("routeDistance").textContent = "—";
  document.getElementById("routeTime").textContent = "—";
  document.getElementById("safetyScore").textContent = "—";

  document.getElementById("pedestrianValue").textContent = "—";
  document.getElementById("lightingValue").textContent = "—";
  document.getElementById("roadValue").textContent = "—";

  document.getElementById("pedestrianBar").style.width = "0%";
  document.getElementById("lightingBar").style.width = "0%";
  document.getElementById("roadBar").style.width = "0%";
});