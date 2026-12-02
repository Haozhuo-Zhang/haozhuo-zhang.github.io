/* Records a city-level visit, shared by the homepage and project pages. */
(function () {
  var APP = "qu5p7nl9";
  var ROOT = "https://keyvalue.immanuel.co/api/KeyVal";
  var SHARDS = ["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7"];
  var CAP = 36;
  var CACHE = "hz-visits-v1";
  var MATCH_KM = 70;

  var state = readCache();
  window.hzVisits = state;
  renderStat();

  window.hzVisits.ready = boot();

  function emit() {
    renderStat();
    window.dispatchEvent(new CustomEvent("hz-visits", { detail: state }));
  }

  async function boot() {
    var loaded = await readMap();
    var place = await locate();
    if (!place || seenToday()) return;
    if (!loaded) loaded = await readMap();
    if (!loaded) return;

    var optimistic = apply(cloneShards(loaded), place).shards;
    state.places = publish(flatten(optimistic));
    state.latest = latestFrom(place) || state.latest;
    emit();

    try {
      var saved = await commit(place);
      state.places = publish(flatten(saved));
      var latest = await writeMeta(place);
      if (latest) state.latest = latest;
      writeCache();
      markToday();
      emit();
    } catch (err) {
      state.places = publish(flatten(loaded));
      emit();
    }
  }

  async function readMap() {
    try {
      var loaded = await loadShards();
      state.places = publish(flatten(loaded));
      state.latest = await loadMeta();
      writeCache();
      emit();
      return loaded;
    } catch (err) {
      return null;
    }
  }

  function siteName() {
    var host = location.hostname.toLowerCase();
    var seg = location.pathname.split("/").filter(Boolean)[0] || "";
    if (host.endsWith("github.io")) return seg || "home";
    return "home";
  }

  function dedupeKey() {
    return "hz-visit:" + siteName() + ":" + new Date().toISOString().slice(0, 10);
  }

  function seenToday() {
    try {
      return localStorage.getItem(dedupeKey()) === "1";
    } catch (err) {
      return false;
    }
  }

  function markToday() {
    try { localStorage.setItem(dedupeKey(), "1"); } catch (err) {}
  }

  function readCache() {
    try {
      var data = JSON.parse(localStorage.getItem(CACHE) || "null");
      if (!data || !Array.isArray(data.places)) return { places: [], latest: null };
      return { places: data.places, latest: data.latest || null };
    } catch (err) {
      return { places: [], latest: null };
    }
  }

  function writeCache() {
    try {
      localStorage.setItem(CACHE, JSON.stringify({ places: state.places, latest: state.latest }));
    } catch (err) {}
  }

  function renderStat() {
    var el = document.getElementById("globe-stat");
    if (!el) return;
    var places = state.places || [];
    var count = places.length;
    if (!count) {
      el.textContent = "Visits will show up here as red points.";
      return;
    }
    var visits = places.reduce(function (sum, place) { return sum + (Number(place.n) || 0); }, 0);
    var cities = count === 1 ? "1 city" : count + " cities";
    var times = visits === 1 ? "1 visit" : visits + " visits";
    el.textContent = cities + " · " + times;
  }

  async function locate() {
    var sources = [
      "https://get.geojs.io/v1/ip/geo.json",
      "https://ipwho.is/"
    ];
    for (var i = 0; i < sources.length; i++) {
      try {
        var data = await getJson(sources[i]);
        if (data && data.success === false) continue;
        var lat = Number(data.latitude);
        var lng = Number(data.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
        if (lat === 0 && lng === 0) continue;
        return { lat: lat, lng: lng, city: data.city, country: data.country };
      } catch (err) {}
    }
    return null;
  }

  async function commit(place) {
    for (var attempt = 0; attempt < 4; attempt++) {
      var before = await loadShards();
      var result = apply(cloneShards(before), place);
      var want = findPoint(flatten(result.shards), place);
      if (!want) throw new Error("save");
      await Promise.all(result.dirty.map(function (index) {
        return putKey(SHARDS[index], serialize(result.shards[index]));
      }));
      var after = await loadShards();
      var got = findPoint(flatten(after), place);
      if (got && got.n >= want.n) return after;
      await sleep(200 * (attempt + 1));
    }
    throw new Error("save");
  }

  function apply(shards, place) {
    var lat = Math.round(place.lat * 10);
    var lng = Math.round(place.lng * 10);
    var day = Math.floor(Date.now() / 86400000);
    var dirty = [];
    var nearest = nearestPoint(shards, place);
    if (nearest) {
      var hit = shards[nearest.shard][nearest.index];
      hit.n += 1;
      hit.day = day;
      return { shards: shards, dirty: [nearest.shard] };
    }
    var target = 0;
    for (var j = 1; j < shards.length; j++) {
      if (shards[j].length < shards[target].length) target = j;
    }
    if (shards[target].length >= CAP) {
      var quiet = quietest(shards);
      shards[quiet.shard].splice(quiet.index, 1);
      dirty.push(quiet.shard);
    }
    shards[target].push({ lat: lat, lng: lng, n: 1, day: day });
    dirty.push(target);
    return { shards: shards, dirty: unique(dirty) };
  }

  function quietest(shards) {
    var best = { shard: 0, index: 0, n: Infinity, day: Infinity };
    shards.forEach(function (list, shard) {
      list.forEach(function (point, index) {
        if (point.n < best.n || (point.n === best.n && point.day < best.day)) {
          best = { shard: shard, index: index, n: point.n, day: point.day };
        }
      });
    });
    return best;
  }

  function findPoint(list, place) {
    var best = null;
    for (var i = 0; i < list.length; i++) {
      var km = distanceKm(place.lat, place.lng, list[i].lat / 10, list[i].lng / 10);
      if (km > MATCH_KM) continue;
      if (!best || km < best.km - 0.01 || (Math.abs(km - best.km) <= 0.01 && list[i].n > best.n)) {
        best = { point: list[i], km: km, n: list[i].n };
      }
    }
    return best ? best.point : null;
  }

  function nearestPoint(shards, place) {
    var best = null;
    shards.forEach(function (list, shard) {
      list.forEach(function (point, index) {
        var km = distanceKm(place.lat, place.lng, point.lat / 10, point.lng / 10);
        if (km > MATCH_KM) return;
        if (!best || km < best.km - 0.01 || (Math.abs(km - best.km) <= 0.01 && point.n > best.n)) {
          best = { shard: shard, index: index, km: km, n: point.n };
        }
      });
    });
    return best;
  }

  function distanceKm(lat1, lng1, lat2, lng2) {
    var earth = 6371;
    var p1 = lat1 * Math.PI / 180;
    var p2 = lat2 * Math.PI / 180;
    var dLat = (lat2 - lat1) * Math.PI / 180;
    var dLng = (lng2 - lng1) * Math.PI / 180;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * earth * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  async function loadShards() {
    var raw = new Array(SHARDS.length);
    var cursor = 0;
    async function worker() {
      while (cursor < SHARDS.length) {
        var index = cursor++;
        var value = await getKey(SHARDS[index]);
        if (value == null) throw new Error("load");
        raw[index] = value;
      }
    }
    await Promise.all([worker(), worker()]);
    return raw.map(parseShard);
  }

  function parseShard(raw) {
    if (!raw || raw === "-") return [];
    var points = [];
    raw.split(";").forEach(function (part) {
      var bits = part.split(",");
      if (bits.length < 3) return;
      var lat = Number(bits[0]);
      var lng = Number(bits[1]);
      var n = Number(bits[2]);
      var day = Number(bits[3] || 0);
      if (!Number.isInteger(lat) || lat < -900 || lat > 900) return;
      if (!Number.isInteger(lng) || lng < -1800 || lng > 1800) return;
      if (!Number.isInteger(n) || n < 1 || n > 1000000) return;
      points.push({ lat: lat, lng: lng, n: n, day: Number.isInteger(day) ? day : 0 });
    });
    return points;
  }

  function serialize(list) {
    if (!list.length) return "-";
    return list.map(function (point) {
      return point.lat + "," + point.lng + "," + point.n + "," + point.day;
    }).join(";");
  }

  function flatten(shards) {
    return shards.reduce(function (all, list) { return all.concat(list); }, []);
  }

  function cloneShards(shards) {
    return shards.map(function (list) {
      return list.map(function (point) {
        return { lat: point.lat, lng: point.lng, n: point.n, day: point.day };
      });
    });
  }

  function shardsFromPublic(places) {
    var shards = SHARDS.map(function () { return []; });
    (places || []).forEach(function (place, index) {
      shards[index % shards.length].push({
        lat: Math.round(place.lat * 10),
        lng: Math.round(place.lng * 10),
        n: place.n,
        day: place.day || 0
      });
    });
    return shards;
  }

  function publish(list) {
    return list.map(function (point) {
      return { lat: point.lat / 10, lng: point.lng / 10, n: point.n, day: point.day };
    });
  }

  function latestFrom(place) {
    var label = labelFor(place);
    if (!label) return null;
    return {
      label: label,
      lat: Math.round(place.lat * 10) / 10,
      lng: Math.round(place.lng * 10) / 10
    };
  }

  function labelFor(place) {
    var city = clean(place.city);
    var country = clean(place.country);
    return [city, country].filter(Boolean).join(", ");
  }

  function clean(value) {
    return String(value || "")
      .replace(/[^\p{L}\p{M}\s.'’-]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 48);
  }

  async function loadMeta() {
    var raw = await getKey("m");
    if (!raw || raw === "-") return null;
    var parts = raw.split("|");
    if (parts.length < 3) return null;
    var lng = Number(parts.pop());
    var lat = Number(parts.pop());
    var label = parts.join("|").trim();
    if (!label || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { label: label, lat: lat / 10, lng: lng / 10 };
  }

  async function writeMeta(place) {
    var latest = latestFrom(place);
    if (!latest) return null;
    var value = latest.label + "|" + Math.round(latest.lat * 10) + "|" + Math.round(latest.lng * 10);
    await putKey("m", value);
    return latest;
  }

  async function getKey(key) {
    for (var attempt = 0; attempt < 4; attempt++) {
      try {
        var response = await fetch(ROOT + "/GetValue/" + APP + "/" + key, { cache: "no-store" });
        if (response.status === 404) return "";
        if (!response.ok) throw new Error(String(response.status));
        var data = await response.json();
        if (typeof data !== "string") throw new Error("shape");
        return data;
      } catch (err) {
        await sleep(250 * (attempt + 1));
      }
    }
    return null;
  }

  async function putKey(key, value) {
    var url = ROOT + "/UpdateValue/" + APP + "/" + key + "/" + encodeURIComponent(value);
    var last = null;
    for (var attempt = 0; attempt < 4; attempt++) {
      try {
        var response = await fetch(url, { method: "POST", body: "", cache: "no-store" });
        if (response.ok) return;
        last = new Error(String(response.status));
      } catch (err) {
        last = err;
      }
      await sleep(250 * (attempt + 1));
    }
    throw last || new Error("write");
  }

  async function getJson(url) {
    var response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }

  function unique(values) {
    return values.filter(function (value, index) { return values.indexOf(value) === index; });
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
})();
