/*
 * CNS Spreadsheet export — client trigger.
 * ------------------------------------------------------------------------------
 * Reads the current plan (READ-ONLY) and POSTs a whole-Demand-Calculator payload
 * to /api/report.xlsx, then downloads the workbook. Reuses CNSReport.buildPayload
 * with no focus (= the whole network) and enriches it with the full flight
 * records from CNSDemand.loadFolder() for the standardised Flights input sheet.
 * Touches none of the existing report logic.
 *
 * Depends on: CNSReport.buildPayload, CNSDemand, CNSScheduler (which charger the day puts a flight on).
 */
window.CNSSpreadsheet = (function () {
    // Where a flight was planned with the chargers on site (demand.js, the rule), or the day puts it on one: the chargers it
    // charges on at each airport, as the day has them, and why they are there. The Charger columns then hold the one where it
    // charges last. A flight that is not flown gets the ones it would be planned with.
    function _chargersAt(t, airports, cfgs) {
        const ruled = CNSDemand.byRule(t), day = CNSDemand.chargingAt(t).map(ident => ({ ident, ids: CNSScheduler.usedAt(t, ident).ids })).filter(x => x.ids.length);
        if (!ruled && !(window.CNSSites && day.some(x => x.ids.some(CNSSites.isSite)))) return {};
        const list = day.length ? day : CNSDemand.chargingAt(t).map(ident => ({ ident, ids: [CNSDemand.chargerAt(t, ident, cfgs[ident]).id] })), last = list[list.length - 1]; if (!last) return {};
        const of = id => (window.CHARGERS_BY_ID || {})[id] || { name: id === t.chargerId ? t.chargerName : id };
        const said = (id, ident) => { const why = CNSDemand.fleetWhy(id, ident, (airports[ident] || { contribs: [] }).contribs, cfgs[ident]); return of(id).name + (why ? ` (${why})` : ''); };
        return { chargerId: last.ids[0], chargerName: of(last.ids[0]).name, chargerPower: of(last.ids[0]).power_kw, chargersAt: list.map(x => `${x.ident}: ${x.ids.map(id => said(id, x.ident)).join(', ')}`).join('; ') };
    }
    // Full, canonical flight records for the round-trippable Flights sheet.
    function _flightsFull() {
        const airports = CNSDemand.computeAirports(), cfgs = CNSDemand.loadCfg();
        return (CNSDemand.loadFolder() || []).map(t => ({
            id: t.id, planeId: t.planeId, planeName: t.planeName, battery: t.battery,
            originIdent: t.originIdent, originName: t.originName, originLat: t.originLat, originLon: t.originLon,
            destIdent: t.destIdent, destName: t.destName, destLat: t.destLat, destLon: t.destLon,
            stops: (t.stops || []).map(s => ({ ident: s.ident, name: s.name, lat: s.lat, lon: s.lon })),
            chargerId: t.chargerId, chargerName: t.chargerName, chargerPower: t.chargerPower,
            ..._chargersAt(t, airports, cfgs),
            tripType: t.tripType, multiLeg: !!t.multiLeg, freqN: t.freqN, freqUnit: t.freqUnit,
            // Expected traffic: it lands here from somewhere unspecified, so there is no origin to print.
            ...(t.visit ? { tripType: 'visit', flownKm: +t.trainingRangeKm || 0, originIdent: '', originName: '', originLat: null, originLon: null } : {}),
        }));
    }

    async function exportXlsx(btn) {
        const folder = CNSDemand.loadFolder();
        if (!folder || !folder.length) {
            alert('Add at least one flight to the folder before exporting a spreadsheet.');
            return;
        }
        const original = btn && btn.innerHTML;
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Exporting…';
        }
        try {
            const payload = CNSReport.buildPayload(null);   // whole DC, no airport focus
            payload.flightsFull = _flightsFull();
            const resp = await fetch('/api/report.xlsx', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!resp.ok) {
                let msg = `Server returned ${resp.status}`;
                try { msg = (await resp.json()).error || msg; } catch (e) {}
                throw new Error(msg);
            }
            const today = new Date().toISOString().slice(0, 10);
            CNSUnits.downloadBlob(await resp.blob(), `nrg2fly-charging-plan-${today}.xlsx`);
        } catch (err) {
            alert('Could not export the spreadsheet: ' + (err && err.message ? err.message : err));
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = original; }
        }
    }

    return { export: exportXlsx, flights: _flightsFull };
})();
