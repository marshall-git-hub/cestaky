let refuelingCount = 0;
let borderCrossingCount = 0;
let stopCount = 0;
let activeSection = 'header';

// Firebase globals
let app, auth, db, driverUid = null, driverCode = null, currentTripId = null, driverName = null;
let saveTimers = new Map(); // debounce timers per path
let hasPendingWrites = false;

// Navigation state
let currentView = 'ride'; // 'ride', 'history', 'view-ride'
let viewingTripId = null;

// Initialize form with today's date and set up tab navigation
document.addEventListener('DOMContentLoaded', function() {
    const today = new Date().toISOString().split('T')[0];
    const now = new Date().toTimeString().slice(0, 5);
    
    document.getElementById('startDate').value = today;
    document.getElementById('startTime').value = now;

    // Init Firebase
    initFirebase();

    // Login overlay
    setupLogin();

    // Set up tab navigation
    const tabButtons = document.querySelectorAll('.tab-btn');
    tabButtons.forEach(btn => {
        btn.addEventListener('click', function() {
            const section = this.getAttribute('data-section');
            switchSection(section);
        });
    });

    // Input autosave bindings (header fields)
    bindHeaderAutosave();

    // Network status
    window.addEventListener('online', updateSyncChip);
    window.addEventListener('offline', updateSyncChip);
});

// Switch between sections
function switchSection(section) {
    // Hide all sections
    document.querySelectorAll('.content-section').forEach(sec => {
        sec.classList.remove('active');
    });
    
    // Remove active class from all tabs
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.remove('active');
    });
    
    // Show selected section
    document.getElementById(`section-${section}`).classList.add('active');
    
    // Add active class to selected tab
    document.querySelector(`[data-section="${section}"]`).classList.add('active');
    
    activeSection = section;
}

function initFirebase() {
    try {
        // firebase config expected in window.FIREBASE_CONFIG from firebase-config.js
        app = firebase.initializeApp(window.FIREBASE_CONFIG);
        auth = firebase.auth();
        db = firebase.firestore();
        db.enablePersistence({ synchronizeTabs: true }).catch(() => {});

        // Monitor pending writes
        db.onSnapshotsInSync(() => {
            // will be called when local writes synced; we'll recompute below
            computePendingWrites();
        });
    } catch (e) {
        console.warn('Firebase init skipped/misconfigured', e);
    }
}

function setupLogin() {
    const overlay = document.getElementById('loginOverlay');
    const loginBtn = document.getElementById('loginBtn');
    const err = document.getElementById('loginError');
    overlay.classList.remove('hidden');

    loginBtn.addEventListener('click', async () => {
        err.classList.add('hidden');
        const code = (document.getElementById('companyCode').value || '').trim();
        if (!db || !auth) { err.textContent = 'Chýba konfigurácia Firebase'; err.classList.remove('hidden'); return; }
        if (!code) { err.textContent = 'Zadajte kód'; err.classList.remove('hidden'); return; }
        try {
            // Verify code in accessCodes/{code}
            const doc = await db.collection('accessCodes').doc(code).get({ source: 'default' });
            if (!doc.exists || doc.data().active !== true) { throw new Error('invalid'); }
            const driverNameFromDoc = doc.data().driverName || null;

            // Sign-in anonymously
            const cred = await auth.signInAnonymously();
            driverUid = cred.user.uid;
            driverCode = code;

            // Prepare current trip id (date-based default)
            currentTripId = new Date().toISOString().slice(0,10) + '-' + driverUid;

            overlay.classList.add('hidden');
            overlay.style.display = 'none';
            updateSyncChip();

            // Store driver name in global variable
            driverName = driverNameFromDoc || 'Vodič';
            
            // Pre-fill driver name from access code (read-only)
            const driverInput = document.getElementById('driver');
            if (driverInput) {
                driverInput.value = driverName;
                driverInput.readOnly = true;
                driverInput.title = 'Meno vodiča je priradené ku kódu: ' + code;
            }
            
            // Update header with driver name
            updateHeaderDriverName();
            
            // Show main content and header - ensure they're visible
            const mainContent = document.querySelector('.main-content');
            if (mainContent) {
                mainContent.style.display = 'block';
                mainContent.style.visibility = 'visible';
            }
            
            const header = document.querySelector('.app-header');
            if (header) {
                header.style.display = 'block';
                header.style.visibility = 'visible';
            }
            
            // Load or create current ride
            await ensureCurrentRide();
            
            // Redirect to history page after login - with a small delay to ensure DOM is ready
            setTimeout(() => {
                navigateToHistory();
            }, 100);
            
            autosaveHeader();
        } catch (e) {
            err.textContent = 'Neplatný alebo neaktívny kód';
            err.classList.remove('hidden');
        }
    });
}

function updateSyncChip() {
    const chip = document.getElementById('syncChip');
    if (!navigator.onLine) {
        chip.textContent = 'Offline';
        chip.classList.add('offline');
        chip.classList.remove('unsaved');
        return;
    }
    chip.classList.remove('offline');
    chip.textContent = hasPendingWrites ? 'Unsaved' : 'Saved';
    if (hasPendingWrites) chip.classList.add('unsaved'); else chip.classList.remove('unsaved');
}

function computePendingWrites() {
    // Cheap approach: after small timeout mark as saved
    setTimeout(() => { hasPendingWrites = false; updateSyncChip(); }, 150);
}

function debounce(pathKey, fn, delay = 700) {
    if (saveTimers.has(pathKey)) clearTimeout(saveTimers.get(pathKey));
    const t = setTimeout(fn, delay);
    saveTimers.set(pathKey, t);
}

function bindHeaderAutosave() {
    const ids = ['driver','vehiclePlate','vehicleVin','trailerPlate','startDate','startTime','endDate','endTime','startOdometer','endOdometer','startFuel','endFuel'];
    ids.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('input', () => autosaveHeader());
        el.addEventListener('change', () => autosaveHeader());
    });

    const changeTrailerBtn = document.getElementById('btnChangeTrailer');
    if (changeTrailerBtn) changeTrailerBtn.addEventListener('click', openTrailerChangeDialog);
}

function getTripDocRef() {
    if (!db || !driverUid || !currentTripId) return null;
    // structure: drivers/{driverUid}/cestaky/{tripId}
    return db.collection('drivers').doc(driverUid).collection('cestaky').doc(currentTripId);
}

function autosaveHeader() {
    const docRef = getTripDocRef();
    if (!docRef) return;
    const header = {
        driver: document.getElementById('driver').value || null,
        vehiclePlate: document.getElementById('vehiclePlate').value || null,
        trailerPlate: document.getElementById('trailerPlate').value || null,
        startDate: document.getElementById('startDate').value || null,
        startTime: document.getElementById('startTime').value || null,
        endDate: document.getElementById('endDate').value || null,
        endTime: document.getElementById('endTime').value || null,
        startOdometer: asNum(document.getElementById('startOdometer').value),
        endOdometer: asNum(document.getElementById('endOdometer').value),
        startFuel: asNum(document.getElementById('startFuel').value),
        endFuel: asNum(document.getElementById('endFuel').value),
        lastUpdatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    };
    hasPendingWrites = true; updateSyncChip();
    debounce('header', async () => {
        await docRef.set({ header }, { merge: true });
        computePendingWrites();
    });
}

function saveSubEntry(collectionName, idSuffix, data) {
    const base = getTripDocRef();
    if (!base) return;
    hasPendingWrites = true; updateSyncChip();
    debounce(`${collectionName}-${idSuffix}`, async () => {
        await base.collection(collectionName).doc(idSuffix).set(data, { merge: true });
        computePendingWrites();
    });
}

function asNum(v) { const n = parseFloat(v); return isNaN(n) ? null : n; }

// Add refueling entry
function addRefueling() {
    refuelingCount++;
    const container = document.getElementById('refuelingContainer');
    
    // Remove empty state if present
    const emptyState = container.querySelector('.empty-state');
    if (emptyState) {
        emptyState.remove();
    }
    
    const entry = document.createElement('div');
    entry.className = 'dynamic-entry';
    entry.id = `refueling-${refuelingCount}`;
    
    entry.innerHTML = `
        <div class="dynamic-entry-header">
            <span class="entry-number">Tankovanie #${refuelingCount}</span>
            <button type="button" class="btn-remove" onclick="removeRefueling(${refuelingCount})" title="Odstrániť">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M6 19C6 20.1 6.9 21 8 21H16C17.1 21 18 20.1 18 19V7H6V19ZM19 4H15.5L14.5 3H9.5L8.5 4H5V6H19V4Z" fill="currentColor"/>
                </svg>
            </button>
        </div>
        <div class="form-row">
            <div class="form-group">
                <label>Dátum</label>
                <input type="date" name="refuelingDate_${refuelingCount}" required>
            </div>
            <div class="form-group">
                <label>Čas</label>
                <input type="time" name="refuelingTime_${refuelingCount}" required>
            </div>
        </div>
        <div class="form-group">
            <label>Miesto tankovania</label>
            <input type="text" name="refuelingLocation_${refuelingCount}" placeholder="Pumpa / mesto" required>
        </div>
        <div class="form-row">
            <div class="form-group">
                <label>Množstvo (l)</label>
                <input type="number" name="refuelingAmount_${refuelingCount}" step="0.1" placeholder="0.0" required>
            </div>
            <div class="form-group">
                <label>Cena celkom (€)</label>
                <input type="number" name="refuelingTotalPrice_${refuelingCount}" step="0.01" placeholder="0.00" required>
            </div>
        </div>
        <div class="form-row">
            <div class="form-group">
                <label>Stav tachometra (km)</label>
                <input type="number" name="refuelingOdometer_${refuelingCount}" step="0.1" placeholder="0" required>
            </div>
        </div>
        <div class="form-group">
            <label>Spôsob platby</label>
            <select name="refuelingPayment_${refuelingCount}" required>
                <option value="">Vyberte spôsob platby</option>
                <option value="eurowag">Eurowag</option>
                <option value="as24">AS24</option>
                <option value="cash">Hotovosť</option>
                <option value="other">Iné</option>
            </select>
        </div>
    `;
    
    container.appendChild(entry);
    container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    // Bind autosave for this entry
    bindRefuelingAutosave(refuelingCount);
}

function removeRefueling(id) {
    const entry = document.getElementById(`refueling-${id}`);
    if (entry) {
        entry.remove();
        
        // Check if container is empty and show empty state
        const container = document.getElementById('refuelingContainer');
        if (container.children.length === 0) {
            container.innerHTML = '<p class="empty-state">Zatiaľ žiadne tankovania</p>';
        }
    }
}

function bindRefuelingAutosave(i) {
    const root = document.getElementById(`refueling-${i}`);
    if (!root) return;
    root.querySelectorAll('input,select').forEach(el => {
        const handler = () => {
            const payload = {
                date: root.querySelector(`[name="refuelingDate_${i}"]`)?.value || null,
                time: root.querySelector(`[name="refuelingTime_${i}"]`)?.value || null,
                location: root.querySelector(`[name="refuelingLocation_${i}"]`)?.value || null,
                amount: asNum(root.querySelector(`[name="refuelingAmount_${i}"]`)?.value),
                totalPrice: asNum(root.querySelector(`[name="refuelingTotalPrice_${i}"]`)?.value),
                odometer: asNum(root.querySelector(`[name="refuelingOdometer_${i}"]`)?.value),
                payment: root.querySelector(`[name="refuelingPayment_${i}"]`)?.value || null,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            };
            saveSubEntry('tankovania', `refueling-${i}`, payload);
        };
        el.addEventListener('input', handler);
        el.addEventListener('change', handler);
    });
}

// Add border crossing entry
function addBorderCrossing() {
    borderCrossingCount++;
    const container = document.getElementById('borderCrossingContainer');
    
    // Remove empty state if present
    const emptyState = container.querySelector('.empty-state');
    if (emptyState) {
        emptyState.remove();
    }
    
    const entry = document.createElement('div');
    entry.className = 'dynamic-entry';
    entry.id = `border-${borderCrossingCount}`;
    
    entry.innerHTML = `
        <div class="dynamic-entry-header">
            <span class="entry-number">Prechod #${borderCrossingCount}</span>
            <button type="button" class="btn-remove" onclick="removeBorderCrossing(${borderCrossingCount})" title="Odstrániť">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M6 19C6 20.1 6.9 21 8 21H16C17.1 21 18 20.1 18 19V7H6V19ZM19 4H15.5L14.5 3H9.5L8.5 4H5V6H19V4Z" fill="currentColor"/>
                </svg>
            </button>
        </div>
        <div class="form-row">
            <div class="form-group">
                <label>Dátum</label>
                <input type="date" name="borderDate_${borderCrossingCount}" required>
            </div>
            <div class="form-group">
                <label>Čas</label>
                <input type="time" name="borderTime_${borderCrossingCount}" required>
            </div>
        </div>
        <div class="form-row">
            <div class="form-group">
                <label>Štát z</label>
                <input type="text" name="borderFrom_${borderCrossingCount}" placeholder="SK" maxlength="2" required>
            </div>
            <div class="form-group">
                <label>Štát do</label>
                <input type="text" name="borderTo_${borderCrossingCount}" placeholder="AT" maxlength="2" required>
            </div>
        </div>
        <div class="form-group">
            <label>Stav tachometra (km)</label>
            <input type="number" name="borderOdometer_${borderCrossingCount}" step="0.1" placeholder="0" required>
        </div>
    `;
    
    container.appendChild(entry);
    container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    bindBorderAutosave(borderCrossingCount);
}

function removeBorderCrossing(id) {
    const entry = document.getElementById(`border-${id}`);
    if (entry) {
        entry.remove();
        
        // Check if container is empty and show empty state
        const container = document.getElementById('borderCrossingContainer');
        if (container.children.length === 0) {
            container.innerHTML = '<p class="empty-state">Zatiaľ žiadne prechody hraníc</p>';
        }
    }
}

function bindBorderAutosave(i) {
    const root = document.getElementById(`border-${i}`);
    if (!root) return;
    const handler = () => {
        const payload = {
            date: root.querySelector(`[name="borderDate_${i}"]`)?.value || null,
            time: root.querySelector(`[name="borderTime_${i}"]`)?.value || null,
            from: root.querySelector(`[name="borderFrom_${i}"]`)?.value || null,
            to: root.querySelector(`[name="borderTo_${i}"]`)?.value || null,
            odometer: asNum(root.querySelector(`[name="borderOdometer_${i}"]`)?.value),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        };
        saveSubEntry('prechody', `border-${i}`, payload);
    };
    root.querySelectorAll('input').forEach(el => {
        el.addEventListener('input', handler);
        el.addEventListener('change', handler);
    });
}

// Add stop entry
function addStop() {
    stopCount++;
    const container = document.getElementById('stopContainer');
    
    // Remove empty state if present
    const emptyState = container.querySelector('.empty-state');
    if (emptyState) {
        emptyState.remove();
    }
    
    const entry = document.createElement('div');
    entry.className = 'dynamic-entry';
    entry.id = `stop-${stopCount}`;
    
    entry.innerHTML = `
        <div class="dynamic-entry-header">
            <span class="entry-number">Zastávka #${stopCount}</span>
            <button type="button" class="btn-remove" onclick="removeStop(${stopCount})" title="Odstrániť">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M6 19C6 20.1 6.9 21 8 21H16C17.1 21 18 20.1 18 19V7H6V19ZM19 4H15.5L14.5 3H9.5L8.5 4H5V6H19V4Z" fill="currentColor"/>
                </svg>
            </button>
        </div>
        <div class="form-group">
            <label>Miesto</label>
            <input type="text" name="stopLocation_${stopCount}" placeholder="Mesto / adresa / GPS" required>
        </div>
        <div class="form-group">
            <label>Poznámka</label>
            <textarea name="stopNote_${stopCount}" placeholder="Poznámka k zastávke"></textarea>
        </div>
        <div class="form-group">
            <label>Stav tachometra (km)</label>
            <input type="number" name="stopOdometer_${stopCount}" step="0.1" placeholder="0" required>
        </div>
        <div class="form-row">
            <div class="form-group">
                <label>Čas príchodu</label>
                <input type="time" name="stopArrival_${stopCount}" required>
            </div>
            <div class="form-group">
                <label>Čas odchodu</label>
                <input type="time" name="stopDeparture_${stopCount}">
            </div>
        </div>
        <div class="form-row">
            <div class="form-group">
                <label>Naložené (kg)</label>
                <input type="number" name="stopLoaded_${stopCount}" step="0.1" placeholder="0">
            </div>
            <div class="form-group">
                <label>Vyložené (kg)</label>
                <input type="number" name="stopUnloaded_${stopCount}" step="0.1" placeholder="0">
            </div>
        </div>
    `;
    
    container.appendChild(entry);
    container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    bindStopAutosave(stopCount);
}

function removeStop(id) {
    const entry = document.getElementById(`stop-${id}`);
    if (entry) {
        entry.remove();
        
        // Check if container is empty and show empty state
        const container = document.getElementById('stopContainer');
        if (container.children.length === 0) {
            container.innerHTML = '<p class="empty-state">Zatiaľ žiadne zastávky</p>';
        }
    }
}

function bindStopAutosave(i) {
    const root = document.getElementById(`stop-${i}`);
    if (!root) return;
    const handler = () => {
        const payload = {
            location: root.querySelector(`[name="stopLocation_${i}"]`)?.value || null,
            note: root.querySelector(`[name="stopNote_${i}"]`)?.value || null,
            odometer: asNum(root.querySelector(`[name="stopOdometer_${i}"]`)?.value),
            arrival: root.querySelector(`[name="stopArrival_${i}"]`)?.value || null,
            departure: root.querySelector(`[name="stopDeparture_${i}"]`)?.value || null,
            loaded: asNum(root.querySelector(`[name="stopLoaded_${i}"]`)?.value),
            unloaded: asNum(root.querySelector(`[name="stopUnloaded_${i}"]`)?.value),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        };
        saveSubEntry('zastavky', `stop-${i}`, payload);
        recomputeHeaderFromStops();
    };
    root.querySelectorAll('input,select,textarea').forEach(el => {
        el.addEventListener('input', handler);
        el.addEventListener('change', handler);
    });
}

function recomputeHeaderFromStops() {
    // Find all stops in DOM and compute start/end date/time and odometer
    const stops = Array.from(document.querySelectorAll('[id^="stop-"]'));
    if (stops.length === 0) return;
    const parseTime = (t) => t && t.length >= 4 ? t : null;
    const toDate = (dateStr) => dateStr || null;
    let first = null, last = null;
    for (const el of stops) {
        const dateEl = el.querySelector('input[name^="stopArrival_"]');
        const depEl = el.querySelector('input[name^="stopDeparture_"]');
        const odoEl = el.querySelector('input[name^="stopOdometer_"]');
        const arrival = parseTime(dateEl?.value || null);
        const departure = parseTime(depEl?.value || null);
        const odometer = asNum(odoEl?.value);
        const dateFieldName = dateEl?.getAttribute('name');
        let idx = null;
        if (dateFieldName) {
            const m = dateFieldName.match(/stopArrival_(\d+)/);
            idx = m ? m[1] : null;
        }
        const dateInput = document.getElementById('startDate');
        const tripDate = dateInput?.value || new Date().toISOString().slice(0,10);
        const current = {
            date: tripDate,
            arrival,
            departure,
            odometer
        };
        if (!first) first = current;
        last = current;
    }
    if (first) {
        document.getElementById('startDate').value = toDate(first.date);
        document.getElementById('startTime').value = first.arrival || '';
        document.getElementById('startOdometer').value = first.odometer != null ? first.odometer : '';
    }
    if (last) {
        document.getElementById('endDate').value = toDate(last.date);
        document.getElementById('endTime').value = last.departure || last.arrival || '';
        document.getElementById('endOdometer').value = last.odometer != null ? last.odometer : '';
    }
    autosaveHeader();
}

// Form submission
document.getElementById('tripForm').addEventListener('submit', function(e) {
    e.preventDefault();
    
    const formData = new FormData(this);
    const data = {};
    
    // Collect all form data
    for (let [key, value] of formData.entries()) {
        if (data[key]) {
            // If key already exists, convert to array
            if (Array.isArray(data[key])) {
                data[key].push(value);
            } else {
                data[key] = [data[key], value];
            }
        } else {
            data[key] = value;
        }
    }
    
    // Organize dynamic entries
    const refuelings = [];
    const borderCrossings = [];
    const stops = [];
    
    for (let i = 1; i <= refuelingCount; i++) {
        const entry = document.getElementById(`refueling-${i}`);
        if (entry) {
            refuelings.push({
                date: data[`refuelingDate_${i}`],
                time: data[`refuelingTime_${i}`],
                location: data[`refuelingLocation_${i}`],
                amount: data[`refuelingAmount_${i}`],
                odometer: data[`refuelingOdometer_${i}`],
                totalPrice: data[`refuelingTotalPrice_${i}`],
                payment: data[`refuelingPayment_${i}`]
            });
        }
    }
    
    for (let i = 1; i <= borderCrossingCount; i++) {
        const entry = document.getElementById(`border-${i}`);
        if (entry) {
            borderCrossings.push({
                date: data[`borderDate_${i}`],
                time: data[`borderTime_${i}`],
                from: data[`borderFrom_${i}`],
                to: data[`borderTo_${i}`],
                odometer: data[`borderOdometer_${i}`]
            });
        }
    }
    
    for (let i = 1; i <= stopCount; i++) {
        const entry = document.getElementById(`stop-${i}`);
        if (entry) {
            stops.push({
                location: data[`stopLocation_${i}`],
                note: data[`stopNote_${i}`],
                arrival: data[`stopArrival_${i}`],
                departure: data[`stopDeparture_${i}`],
                odometer: data[`stopOdometer_${i}`],
                loaded: data[`stopLoaded_${i}`],
                unloaded: data[`stopUnloaded_${i}`]
            });
        }
    }
    
    const tripData = {
        header: {
            driver: data.driver,
            vehiclePlate: data.vehiclePlate,
            startDate: data.startDate,
            startTime: data.startTime,
            endDate: data.endDate,
            endTime: data.endTime,
            startOdometer: data.startOdometer,
            endOdometer: data.endOdometer,
            startFuel: data.startFuel,
            endFuel: data.endFuel
        },
        refuelings: refuelings,
        borderCrossings: borderCrossings,
        stops: stops
    };
    
    // Also persist full header immediately
    autosaveHeader();
    console.log('Trip Data (local):', JSON.stringify(tripData, null, 2));
    alert('Údaje uložené (autosave).');
});

// Trailer change dialog (simple)
function openTrailerChangeDialog() {
    const newPlate = prompt('Nový príves (SPZ):', document.getElementById('trailerPlate').value || '');
    if (newPlate === null) return;
    document.getElementById('trailerPlate').value = newPlate;
    // Persist trailer change as history entry
    const base = getTripDocRef();
    if (!base) return;
    hasPendingWrites = true; updateSyncChip();
    const histItem = { trailerPlate: newPlate, fromTs: firebase.firestore.FieldValue.serverTimestamp(), toTs: null };
    base.set({ trailerIdHistory: firebase.firestore.FieldValue.arrayUnion(histItem) }, { merge: true })
        .then(() => computePendingWrites());
    autosaveHeader();
}

// Update header with driver name
function updateHeaderDriverName() {
    const headerName = document.getElementById('headerDriverName');
    if (headerName) {
        headerName.textContent = driverName || 'Vodič';
    }
}

// Navigation functions
function navigateToHistory() {
    currentView = 'history';
    viewingTripId = null;
    
    // Ensure main content is visible
    const mainContent = document.querySelector('.main-content');
    if (mainContent) {
        mainContent.style.display = 'block';
        mainContent.style.visibility = 'visible';
    }
    
    updateView();
    loadRideHistory();
}

function navigateToCurrentRide() {
    currentView = 'ride';
    viewingTripId = null;
    updateView();
}

function viewPastRide(tripId) {
    currentView = 'view-ride';
    viewingTripId = tripId;
    updateView();
    loadPastRide(tripId);
}

// Open ride for editing (for in-progress rides)
async function openRideForEditing(tripId) {
    if (!db || !driverUid) return;
    
    // Set as current trip
    currentTripId = tripId;
    currentView = 'ride';
    
    // Load the ride data into the form
    await loadRideData(tripId, false);
    
    // Update view to show edit mode
    updateView();
}

function updateView() {
    // Hide all sections
    document.querySelectorAll('.content-section').forEach(sec => {
        sec.classList.remove('active');
        sec.style.display = 'none';
    });
    
    // Hide/show tab navigation
    const tabNav = document.getElementById('tabNavigation');
    const finishBtn = document.getElementById('finishRideContainer');
    const backBtn = document.getElementById('backBtn');
    const syncChip = document.getElementById('syncChip');
    const headerLogoutBtn = document.getElementById('headerLogoutBtn');
    
    if (currentView === 'ride') {
        const section = document.getElementById('section-header');
        if (section) {
            section.classList.add('active');
            section.style.display = 'block';
        }
        if (tabNav) {
            tabNav.classList.remove('hidden');
            tabNav.style.display = 'grid';
        }
        if (finishBtn) {
            finishBtn.classList.remove('hidden');
            finishBtn.style.display = 'block';
        }
        if (backBtn) {
            backBtn.classList.remove('hidden');
            backBtn.style.display = 'flex';
            backBtn.onclick = () => navigateToHistory();
        }
        if (syncChip) {
            syncChip.classList.remove('hidden');
            syncChip.style.display = 'block';
        }
        if (headerLogoutBtn) {
            headerLogoutBtn.classList.add('hidden');
            headerLogoutBtn.style.display = 'none';
        }
        switchSection('header');
    } else if (currentView === 'history') {
        const section = document.getElementById('section-history');
        if (section) {
            section.classList.add('active');
            section.style.display = 'block';
        }
        if (tabNav) {
            tabNav.classList.add('hidden');
            tabNav.style.display = 'none';
        }
        if (finishBtn) {
            finishBtn.classList.add('hidden');
            finishBtn.style.display = 'none';
        }
        if (backBtn) {
            backBtn.classList.add('hidden');
            backBtn.style.display = 'none';
        }
        if (syncChip) {
            syncChip.classList.add('hidden');
            syncChip.style.display = 'none';
        }
        if (headerLogoutBtn) {
            headerLogoutBtn.classList.remove('hidden');
            headerLogoutBtn.style.display = 'flex';
        }
    } else if (currentView === 'view-ride') {
        const section = document.getElementById('section-view-ride');
        if (section) {
            section.classList.add('active');
            section.style.display = 'block';
        }
        if (tabNav) {
            tabNav.classList.add('hidden');
            tabNav.style.display = 'none';
        }
        if (finishBtn) {
            finishBtn.classList.add('hidden');
            finishBtn.style.display = 'none';
        }
        if (backBtn) {
            backBtn.classList.remove('hidden');
            backBtn.style.display = 'flex';
            backBtn.onclick = () => navigateToHistory();
        }
        if (syncChip) {
            syncChip.classList.add('hidden');
            syncChip.style.display = 'none';
        }
        if (headerLogoutBtn) {
            headerLogoutBtn.classList.add('hidden');
            headerLogoutBtn.style.display = 'none';
        }
    }
}

// Ensure current ride exists
async function ensureCurrentRide() {
    if (!db || !driverUid) return;
    
    try {
        // Check if there's an incomplete ride
        const ridesRef = db.collection('drivers').doc(driverUid).collection('cestaky');
        // Get all rides and filter client-side (Firestore doesn't support != queries easily)
        const snapshot = await ridesRef.limit(10).get();
        
        let incompleteRide = null;
        snapshot.forEach(doc => {
            const data = doc.data();
            if (data.completed !== true) {
                incompleteRide = { id: doc.id, data: data };
            }
        });
        
        if (incompleteRide) {
            // Use existing incomplete ride
            currentTripId = incompleteRide.id;
            await loadRideData(currentTripId, false);
        } else {
            // Create new ride
            currentTripId = new Date().toISOString().slice(0,10) + '-' + driverUid;
            const today = new Date().toISOString().split('T')[0];
            const now = new Date().toTimeString().slice(0, 5);
            document.getElementById('startDate').value = today;
            document.getElementById('startTime').value = now;
        }
    } catch (e) {
        console.error('Error ensuring current ride:', e);
        // Fallback to creating new ride
        currentTripId = new Date().toISOString().slice(0,10) + '-' + driverUid;
        const today = new Date().toISOString().split('T')[0];
        const now = new Date().toTimeString().slice(0, 5);
        document.getElementById('startDate').value = today;
        document.getElementById('startTime').value = now;
    }
}

// Load ride data into form
async function loadRideData(tripId, readOnly = false) {
    if (!db || !driverUid) return;
    
    const docRef = db.collection('drivers').doc(driverUid).collection('cestaky').doc(tripId);
    const doc = await docRef.get();
    
    if (!doc.exists) return;
    
    const data = doc.data();
    
    // Load header
    if (data.header) {
        const h = data.header;
        if (document.getElementById('driver')) document.getElementById('driver').value = h.driver || '';
        if (document.getElementById('vehiclePlate')) document.getElementById('vehiclePlate').value = h.vehiclePlate || '';
        if (document.getElementById('trailerPlate')) document.getElementById('trailerPlate').value = h.trailerPlate || '';
        if (document.getElementById('startDate')) document.getElementById('startDate').value = h.startDate || '';
        if (document.getElementById('startTime')) document.getElementById('startTime').value = h.startTime || '';
        if (document.getElementById('endDate')) document.getElementById('endDate').value = h.endDate || '';
        if (document.getElementById('endTime')) document.getElementById('endTime').value = h.endTime || '';
        if (document.getElementById('startOdometer')) document.getElementById('startOdometer').value = h.startOdometer || '';
        if (document.getElementById('endOdometer')) document.getElementById('endOdometer').value = h.endOdometer || '';
        if (document.getElementById('startFuel')) document.getElementById('startFuel').value = h.startFuel || '';
        if (document.getElementById('endFuel')) document.getElementById('endFuel').value = h.endFuel || '';
    }
    
    if (readOnly) return;
    
    // Load sub-collections
    await loadSubCollection('tankovania', 'refueling', addRefueling, bindRefuelingAutosave);
    await loadSubCollection('prechody', 'border', addBorderCrossing, bindBorderAutosave);
    await loadSubCollection('zastavky', 'stop', addStop, bindStopAutosave);
}

async function loadSubCollection(collectionName, prefix, addFn, bindFn) {
    if (!db || !driverUid || !currentTripId) return;
    
    const base = getTripDocRef();
    if (!base) return;
    
    // Clear existing entries first
    if (prefix === 'refueling') {
        document.getElementById('refuelingContainer').innerHTML = '';
        refuelingCount = 0;
    } else if (prefix === 'border') {
        document.getElementById('borderCrossingContainer').innerHTML = '';
        borderCrossingCount = 0;
    } else if (prefix === 'stop') {
        document.getElementById('stopContainer').innerHTML = '';
        stopCount = 0;
    }
    
    const snapshot = await base.collection(collectionName).get();
    
    if (snapshot.empty) {
        // Show empty state
        if (prefix === 'refueling') {
            document.getElementById('refuelingContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne tankovania</p>';
        } else if (prefix === 'border') {
            document.getElementById('borderCrossingContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne prechody hraníc</p>';
        } else if (prefix === 'stop') {
            document.getElementById('stopContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne zastávky</p>';
        }
        return;
    }
    
    // First pass: determine max count
    snapshot.forEach(doc => {
        const match = doc.id.match(new RegExp(`${prefix}-(\\d+)`));
        if (match) {
            const num = parseInt(match[1]);
            if (prefix === 'refueling') refuelingCount = Math.max(refuelingCount, num);
            else if (prefix === 'border') borderCrossingCount = Math.max(borderCrossingCount, num);
            else if (prefix === 'stop') stopCount = Math.max(stopCount, num);
        }
    });
    
    // Second pass: add entries and populate
    snapshot.forEach(doc => {
        const data = doc.data();
        const match = doc.id.match(new RegExp(`${prefix}-(\\d+)`));
        if (match) {
            const num = parseInt(match[1]);
            addFn();
            const entry = document.getElementById(`${prefix === 'refueling' ? 'refueling' : prefix === 'border' ? 'border' : 'stop'}-${num}`);
            if (entry) {
                populateEntry(entry, data, prefix, num);
                bindFn(num);
            }
        }
    });
}

function populateEntry(entry, data, prefix, num) {
    if (prefix === 'refueling') {
        entry.querySelector(`[name="refuelingDate_${num}"]`).value = data.date || '';
        entry.querySelector(`[name="refuelingTime_${num}"]`).value = data.time || '';
        entry.querySelector(`[name="refuelingLocation_${num}"]`).value = data.location || '';
        entry.querySelector(`[name="refuelingAmount_${num}"]`).value = data.amount || '';
        entry.querySelector(`[name="refuelingTotalPrice_${num}"]`).value = data.totalPrice || '';
        entry.querySelector(`[name="refuelingOdometer_${num}"]`).value = data.odometer || '';
        entry.querySelector(`[name="refuelingPayment_${num}"]`).value = data.payment || '';
    } else if (prefix === 'border') {
        entry.querySelector(`[name="borderDate_${num}"]`).value = data.date || '';
        entry.querySelector(`[name="borderTime_${num}"]`).value = data.time || '';
        entry.querySelector(`[name="borderFrom_${num}"]`).value = data.from || '';
        entry.querySelector(`[name="borderTo_${num}"]`).value = data.to || '';
        entry.querySelector(`[name="borderOdometer_${num}"]`).value = data.odometer || '';
    } else if (prefix === 'stop') {
        entry.querySelector(`[name="stopLocation_${num}"]`).value = data.location || '';
        entry.querySelector(`[name="stopNote_${num}"]`).value = data.note || '';
        entry.querySelector(`[name="stopOdometer_${num}"]`).value = data.odometer || '';
        entry.querySelector(`[name="stopArrival_${num}"]`).value = data.arrival || '';
        entry.querySelector(`[name="stopDeparture_${num}"]`).value = data.departure || '';
        entry.querySelector(`[name="stopLoaded_${num}"]`).value = data.loaded || '';
        entry.querySelector(`[name="stopUnloaded_${num}"]`).value = data.unloaded || '';
    }
}

// Load ride history
async function loadRideHistory() {
    if (!db || !driverUid) return;
    
    const container = document.getElementById('historyContainer');
    if (!container) return;
    
    container.innerHTML = '<p class="empty-state">Načítavam históriu...</p>';
    
    try {
        const ridesRef = db.collection('drivers').doc(driverUid).collection('cestaky');
        // Get all rides, we'll sort client-side
        const snapshot = await ridesRef.limit(50).get();
        
        if (snapshot.empty) {
            container.innerHTML = '<p class="empty-state">Zatiaľ žiadne jazdy</p>';
            return;
        }
        
        container.innerHTML = '';
        
        // Convert to array and sort
        const rides = [];
        snapshot.forEach(doc => {
            const data = doc.data();
            let sortKey = 0;
            if (data.completedAt && data.completedAt.toMillis) {
                sortKey = data.completedAt.toMillis();
            } else if (data.header?.lastUpdatedAt?.toMillis) {
                sortKey = data.header.lastUpdatedAt.toMillis();
            } else {
                // Fallback to document ID timestamp or current time
                sortKey = Date.now();
            }
            rides.push({
                id: doc.id,
                ...data,
                sortKey: sortKey
            });
        });
        
        // Sort by completedAt or lastUpdatedAt, newest first
        rides.sort((a, b) => b.sortKey - a.sortKey);
        
        rides.forEach(ride => {
            const isCompleted = ride.completed === true;
            const header = ride.header || {};
            const startDate = header.startDate || 'Neznámy dátum';
            const driver = header.driver || driverName || 'Vodič';
            const vehicle = header.vehiclePlate || '-';
            const distance = header.endOdometer && header.startOdometer 
                ? (header.endOdometer - header.startOdometer).toFixed(1) + ' km'
                : '-';
            
            const item = document.createElement('div');
            item.className = 'history-item';
            
            // If ride is in progress, open it for editing, otherwise view-only
            if (isCompleted) {
                item.onclick = () => viewPastRide(ride.id);
            } else {
                item.onclick = () => openRideForEditing(ride.id);
            }
            
            item.innerHTML = `
                <div class="history-item-header">
                    <div class="history-item-date">${formatDate(startDate)}</div>
                    <div class="history-item-status ${isCompleted ? 'completed' : 'in-progress'}">
                        ${isCompleted ? 'Dokončené' : 'Prebieha'}
                    </div>
                </div>
                <div class="history-item-details">
                    <div class="history-item-detail">
                        <span class="material-symbols-outlined">person</span>
                        <span>${driver}</span>
                    </div>
                    <div class="history-item-detail">
                        <span class="material-symbols-outlined">directions_car</span>
                        <span>${vehicle}</span>
                    </div>
                    <div class="history-item-detail">
                        <span class="material-symbols-outlined">straighten</span>
                        <span>${distance}</span>
                    </div>
                </div>
            `;
            
            container.appendChild(item);
        });
    } catch (e) {
        console.error('Error loading history:', e);
        container.innerHTML = '<p class="empty-state">Chyba pri načítaní histórie</p>';
    }
}

function formatDate(dateStr) {
    if (!dateStr) return 'Neznámy dátum';
    try {
        const date = new Date(dateStr + 'T00:00:00');
        return date.toLocaleDateString('sk-SK', { day: '2-digit', month: '2-digit', year: 'numeric' });
    } catch {
        return dateStr;
    }
}

// Load past ride in read-only view
async function loadPastRide(tripId) {
    if (!db || !driverUid) return;
    
    const container = document.getElementById('viewRideContainer');
    if (!container) return;
    
    container.innerHTML = '<p class="empty-state">Načítavam údaje...</p>';
    
    try {
        const docRef = db.collection('drivers').doc(driverUid).collection('cestaky').doc(tripId);
        const doc = await docRef.get();
        
        if (!doc.exists) {
            container.innerHTML = '<p class="empty-state">Jazda nebola nájdená</p>';
            return;
        }
        
        const data = doc.data();
        const header = data.header || {};
        
        let html = '<div class="view-ride-section">';
        html += '<div class="view-ride-section-title"><span class="material-symbols-outlined">description</span>Hlavička jazdy</div>';
        html += renderReadonlyFields(header, [
            { key: 'driver', label: 'Šofér' },
            { key: 'vehiclePlate', label: 'SPZ' },
            { key: 'trailerPlate', label: 'Príves (SPZ)' },
            { key: 'startDate', label: 'Dátum začiatku' },
            { key: 'startTime', label: 'Čas začiatku' },
            { key: 'endDate', label: 'Dátum konca' },
            { key: 'endTime', label: 'Čas konca' },
            { key: 'startOdometer', label: 'Začiatočný stav (km)', format: (v) => v != null ? v.toFixed(1) : null },
            { key: 'endOdometer', label: 'Konečný stav (km)', format: (v) => v != null ? v.toFixed(1) : null },
            { key: 'startFuel', label: 'Začiatočné PHM (l)', format: (v) => v != null ? v.toFixed(1) : null },
            { key: 'endFuel', label: 'Konečné PHM (l)', format: (v) => v != null ? v.toFixed(1) : null },
        ]);
        html += '</div>';
        
        // Load sub-collections
        const tankovania = await loadSubCollectionForView(docRef, 'tankovania');
        if (tankovania.length > 0) {
            html += '<div class="view-ride-section">';
            html += '<div class="view-ride-section-title"><span class="material-symbols-outlined">local_gas_station</span>Tankovania</div>';
            tankovania.forEach((item, idx) => {
                html += '<div class="readonly-entry">';
                html += `<div class="readonly-entry-title">Tankovanie #${idx + 1}</div>`;
                html += renderReadonlyFields(item, [
                    { key: 'date', label: 'Dátum' },
                    { key: 'time', label: 'Čas' },
                    { key: 'location', label: 'Miesto' },
                    { key: 'amount', label: 'Množstvo (l)', format: (v) => v != null ? v.toFixed(1) : null },
                    { key: 'totalPrice', label: 'Cena celkom (€)', format: (v) => v != null ? v.toFixed(2) : null },
                    { key: 'odometer', label: 'Stav tachometra (km)', format: (v) => v != null ? v.toFixed(1) : null },
                    { key: 'payment', label: 'Spôsob platby' },
                ]);
                html += '</div>';
            });
            html += '</div>';
        }
        
        const prechody = await loadSubCollectionForView(docRef, 'prechody');
        if (prechody.length > 0) {
            html += '<div class="view-ride-section">';
            html += '<div class="view-ride-section-title"><span class="material-symbols-outlined">place</span>Prechody hraníc</div>';
            prechody.forEach((item, idx) => {
                html += '<div class="readonly-entry">';
                html += `<div class="readonly-entry-title">Prechod #${idx + 1}</div>`;
                html += renderReadonlyFields(item, [
                    { key: 'date', label: 'Dátum' },
                    { key: 'time', label: 'Čas' },
                    { key: 'from', label: 'Štát z' },
                    { key: 'to', label: 'Štát do' },
                    { key: 'odometer', label: 'Stav tachometra (km)', format: (v) => v != null ? v.toFixed(1) : null },
                ]);
                html += '</div>';
            });
            html += '</div>';
        }
        
        const zastavky = await loadSubCollectionForView(docRef, 'zastavky');
        if (zastavky.length > 0) {
            html += '<div class="view-ride-section">';
            html += '<div class="view-ride-section-title"><span class="material-symbols-outlined">flyover</span>Zastávky</div>';
            zastavky.forEach((item, idx) => {
                html += '<div class="readonly-entry">';
                html += `<div class="readonly-entry-title">Zastávka #${idx + 1}</div>`;
                html += renderReadonlyFields(item, [
                    { key: 'location', label: 'Miesto' },
                    { key: 'note', label: 'Poznámka' },
                    { key: 'odometer', label: 'Stav tachometra (km)', format: (v) => v != null ? v.toFixed(1) : null },
                    { key: 'arrival', label: 'Čas príchodu' },
                    { key: 'departure', label: 'Čas odchodu' },
                    { key: 'loaded', label: 'Naložené (kg)', format: (v) => v != null ? v.toFixed(1) : null },
                    { key: 'unloaded', label: 'Vyložené (kg)', format: (v) => v != null ? v.toFixed(1) : null },
                ]);
                html += '</div>';
            });
            html += '</div>';
        }
        
        container.innerHTML = html;
    } catch (e) {
        console.error('Error loading past ride:', e);
        container.innerHTML = '<p class="empty-state">Chyba pri načítaní údajov</p>';
    }
}

async function loadSubCollectionForView(docRef, collectionName) {
    const snapshot = await docRef.collection(collectionName).get();
    const items = [];
    snapshot.forEach(doc => {
        items.push(doc.data());
    });
    return items.sort((a, b) => {
        const dateA = a.date || '';
        const timeA = a.time || '';
        const dateB = b.date || '';
        const timeB = b.time || '';
        return (dateA + timeA).localeCompare(dateB + timeB);
    });
}

function renderReadonlyFields(data, fields) {
    let html = '';
    fields.forEach(field => {
        const value = data[field.key];
        const formatted = field.format ? field.format(value) : value;
        html += '<div class="readonly-field">';
        html += `<div class="readonly-field-label">${field.label}</div>`;
        html += `<div class="readonly-field-value ${!formatted ? 'empty' : ''}">${formatted || '(prázdne)'}</div>`;
        html += '</div>';
    });
    return html;
}

// Finish current ride
async function finishCurrentRide() {
    if (!db || !driverUid || !currentTripId) return;
    
    if (!confirm('Naozaj chcete dokončiť túto jazdu? Po dokončení sa vytvorí nová jazda.')) {
        return;
    }
    
    try {
        const docRef = getTripDocRef();
        if (docRef) {
            await docRef.set({
                completed: true,
                completedAt: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
        }
        
        // Clear form
        refuelingCount = 0;
        borderCrossingCount = 0;
        stopCount = 0;
        
        document.getElementById('refuelingContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne tankovania</p>';
        document.getElementById('borderCrossingContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne prechody hraníc</p>';
        document.getElementById('stopContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne zastávky</p>';
        
        // Reset form fields
        const today = new Date().toISOString().split('T')[0];
        const now = new Date().toTimeString().slice(0, 5);
        document.getElementById('startDate').value = today;
        document.getElementById('startTime').value = now;
        document.getElementById('endDate').value = '';
        document.getElementById('endTime').value = '';
        document.getElementById('vehiclePlate').value = '';
        document.getElementById('trailerPlate').value = '';
        document.getElementById('startOdometer').value = '';
        document.getElementById('endOdometer').value = '';
        document.getElementById('startFuel').value = '';
        document.getElementById('endFuel').value = '';
        
        // Create new ride
        currentTripId = new Date().toISOString().slice(0,10) + '-' + driverUid;
        
        // Navigate to history
        navigateToHistory();
        
        alert('Jazda bola dokončená. Vytvorila sa nová jazda.');
    } catch (e) {
        console.error('Error finishing ride:', e);
        alert('Chyba pri dokončovaní jazdy');
    }
}

// Create new ride
async function createNewRide() {
    if (!db || !driverUid) return;
    
    try {
        // Create new ride ID
        currentTripId = new Date().toISOString().slice(0,10) + '-' + driverUid;
        
        // Clear form
        refuelingCount = 0;
        borderCrossingCount = 0;
        stopCount = 0;
        
        document.getElementById('refuelingContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne tankovania</p>';
        document.getElementById('borderCrossingContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne prechody hraníc</p>';
        document.getElementById('stopContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne zastávky</p>';
        
        // Reset form fields
        const today = new Date().toISOString().split('T')[0];
        const now = new Date().toTimeString().slice(0, 5);
        document.getElementById('startDate').value = today;
        document.getElementById('startTime').value = now;
        document.getElementById('endDate').value = '';
        document.getElementById('endTime').value = '';
        document.getElementById('vehiclePlate').value = '';
        document.getElementById('trailerPlate').value = '';
        document.getElementById('startOdometer').value = '';
        document.getElementById('endOdometer').value = '';
        document.getElementById('startFuel').value = '';
        document.getElementById('endFuel').value = '';
        
        // Navigate to ride view
        navigateToCurrentRide();
    } catch (e) {
        console.error('Error creating new ride:', e);
        alert('Chyba pri vytváraní novej jazdy');
    }
}

// Logout
async function logout() {
    if (!auth) return;
    
    try {
        await auth.signOut();
        
        // Clear state
        driverUid = null;
        driverCode = null;
        currentTripId = null;
        driverName = null;
        currentView = 'ride';
        viewingTripId = null;
        
        // Clear form
        refuelingCount = 0;
        borderCrossingCount = 0;
        stopCount = 0;
        document.getElementById('tripForm').reset();
        document.getElementById('refuelingContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne tankovania</p>';
        document.getElementById('borderCrossingContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne prechody hraníc</p>';
        document.getElementById('stopContainer').innerHTML = '<p class="empty-state">Zatiaľ žiadne zastávky</p>';
        
        // Hide all sections
        document.querySelectorAll('.content-section').forEach(sec => {
            sec.classList.remove('active');
            sec.style.display = 'none';
        });
        
        // Hide main content areas
        const mainContent = document.querySelector('.main-content');
        if (mainContent) mainContent.style.display = 'none';
        
        const header = document.querySelector('.app-header');
        if (header) header.style.display = 'none';
        
        // Hide navigation elements
        const tabNav = document.getElementById('tabNavigation');
        const finishBtn = document.getElementById('finishRideContainer');
        const backBtn = document.getElementById('backBtn');
        const syncChip = document.getElementById('syncChip');
        const headerLogoutBtn = document.getElementById('headerLogoutBtn');
        
        if (tabNav) {
            tabNav.classList.add('hidden');
            tabNav.style.display = 'none';
        }
        if (finishBtn) {
            finishBtn.classList.add('hidden');
            finishBtn.style.display = 'none';
        }
        if (backBtn) {
            backBtn.classList.add('hidden');
            backBtn.style.display = 'none';
        }
        if (syncChip) {
            syncChip.classList.add('hidden');
            syncChip.style.display = 'none';
        }
        if (headerLogoutBtn) {
            headerLogoutBtn.classList.add('hidden');
            headerLogoutBtn.style.display = 'none';
        }
        
        // Show login overlay
        const loginOverlay = document.getElementById('loginOverlay');
        loginOverlay.classList.remove('hidden');
        loginOverlay.style.display = 'flex';
        document.getElementById('companyCode').value = '';
        document.getElementById('companyCode').focus();
    } catch (e) {
        console.error('Error logging out:', e);
    }
}
