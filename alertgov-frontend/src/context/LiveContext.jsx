import React, { createContext, useContext, useEffect, useState } from 'react';
import { useAuth } from './AuthContext';
import { IncidentService, ReferenceDataService, AnalyticsService, NotificationService, ApprovalService, WeatherService } from '../api';

const LiveContext = createContext();

export function LiveProvider({ children }) {
  const [tick, setTick] = useState(0);
  const [incidents, setIncidents] = useState([]);
  const [districts, setDistricts] = useState({});
  const [resources, setResources] = useState({ fireTrucks: [], policeUnits: [] });
  const [analytics, setAnalytics] = useState({
    activeIncidents: 0, criticalAlerts: 0, resourcesDeployed: 0, peopleAtRisk: 0,
    dailyTrends: [], districtBreakdown: [], severityBreakdown: [],
    incidentsByType: [], incidentsBySeverity: [], incidentsByDay: [],
    responseTime: [
      { month: 'Jan', avg: 14.2 }, { month: 'Feb', avg: 12.8 }, { month: 'Mar', avg: 11.5 },
      { month: 'Apr', avg: 10.2 }, { month: 'May', avg: 8.9 }, { month: 'Jun', avg: 8.4 },
      { month: 'Jul', avg: 7.8 }, { month: 'Aug', avg: 7.2 }, { month: 'Sep', avg: 6.9 }
    ], 
    broadcastByMonth: [
      { month: 'Jan', broadcasts: 3 }, { month: 'Feb', broadcasts: 5 }, { month: 'Mar', broadcasts: 2 },
      { month: 'Apr', broadcasts: 8 }, { month: 'May', broadcasts: 12 }, { month: 'Jun', broadcasts: 9 },
      { month: 'Jul', broadcasts: 14 }, { month: 'Aug', broadcasts: 18 }, { month: 'Sep', broadcasts: 7 }
    ]
  });
  const [notifications, setNotifications] = useState([]);
  const [weather, setWeather] = useState(null);
  const [approvals, setApprovals] = useState([]);
  
  const { user } = useAuth();

  useEffect(() => {
    // Initial fetch of reference data
    const fetchReferenceData = async () => {
      try {
        const dists = await ReferenceDataService.getDistricts();
        const distObj = {};
        dists.forEach(d => {
            try { distObj[d.name] = JSON.parse(d.taluksJson); } catch (e) { distObj[d.name] = []; }
        });
        setDistricts(distObj);

        const res = await ReferenceDataService.getResources();
        setResources(res);
      } catch (err) {
        console.error("Error fetching reference data:", err);
      }
    };
    fetchReferenceData();
  }, []);

  useEffect(() => {
    const norm = (s) => (s || '').toString().toLowerCase().replace(/[^a-z0-9]/g, '');

    // Polling for incidents, analytics, notifications, approvals, weather
    const fetchLiveData = async () => {
      try {
        if (!user) return;
        
        // 1. Fetch Incidents
        const data = await IncidentService.getAllIncidents();
        const rawList = Array.isArray(data) ? data : [];
        
        const filtered = rawList.filter(inc => {
          if (user.role === 'state') return true;

          const userDist = norm(user.district);
          const incDist = norm(inc.district);
          const userTaluk = norm(user.taluk);
          const incTaluk = norm(inc.taluk);
          const userVill = norm(user.village);
          const incVill = norm(inc.village);
          const incReporter = norm(inc.reportedBy);

          // State level or Tamil Nadu matches all
          if (userDist === 'tamilnadu' || !userDist) return true;

          // District & Collector level
          if (user.role === 'district' || user.role === 'collector') {
            return !incDist || incDist === 'unknown' || incDist === userDist;
          }

          // Taluk level
          if (user.role === 'taluk') {
            const distMatch = !incDist || incDist === 'unknown' || incDist === userDist;
            if (!distMatch) return false;

            // Direct taluk match
            if (incTaluk && incTaluk !== 'unknown' && (incTaluk === userTaluk || incTaluk.includes(userTaluk) || userTaluk.includes(incTaluk))) {
              return true;
            }

            // Reporter is a village officer in this taluk (e.g. VEO-COIMBATORESOUTH-1)
            if (incReporter && userTaluk && (incReporter.includes(userTaluk) || userTaluk.includes(incReporter.replace(/^veo/, '')))) {
              return true;
            }

            // Unassigned / Unknown taluk in the same district
            if (!incTaluk || incTaluk === 'unknown' || incTaluk === '') {
              return true;
            }

            return false;
          }

          // Village level
          if (user.role === 'village') {
            if (inc.reportedBy && inc.reportedBy === user.id) return true;
            const talukMatch = !incTaluk || incTaluk === 'unknown' || incTaluk === userTaluk;
            const villMatch = !incVill || incVill === 'unknown' || incVill === userVill;
            return talukMatch && (villMatch || incReporter === norm(user.id));
          }

          return true;
        });

        setIncidents(prev => {
          return filtered.map(newInc => {
            let severity = newInc.severity;
            if (!severity || severity === 'null' || severity === 'Unknown') {
              if (newInc.aiSummary) {
                const m = newInc.aiSummary.match(/Severity:\s*([A-Za-z\s]+)/i);
                if (m) severity = m[1].trim();
              }
            }
            if (!severity || severity === 'null') severity = 'High';

            let title = newInc.title;
            if (!title || title.trim() === 'at' || title.trim() === 'at Unknown' || title.trim() === ' at ' || title.trim() === '') {
              const cat = newInc.category || 'Emergency Incident';
              const loc = (newInc.village && newInc.village !== 'Unknown') 
                ? newInc.village 
                : ((newInc.taluk && newInc.taluk !== 'Unknown') ? newInc.taluk : (newInc.district || user?.taluk || 'Coimbatore South'));
              title = `${cat} at ${loc}`;
            }

            let description = newInc.description;
            if (!description || description.trim() === '' || description === 'null') {
              description = `${newInc.category || 'Emergency incident'} reported in ${newInc.village || newInc.taluk || newInc.district || 'the area'}. Verification and dispatch in progress.`;
            }

            let location = newInc.location;
            if (!location || !location.lat) {
              location = {
                lat: 10.9980,
                lng: 76.9620,
                address: `${newInc.village && newInc.village !== 'Unknown' ? newInc.village + ', ' : ''}${newInc.taluk && newInc.taluk !== 'Unknown' ? newInc.taluk : (user?.taluk || 'Coimbatore South')}, ${newInc.district || 'Coimbatore'}`
              };
            }

            const existingInc = prev.find(i => i.id === newInc.id);
            return {
              ...newInc,
              severity,
              title,
              description,
              location,
              taluk: newInc.taluk && newInc.taluk !== 'Unknown' ? newInc.taluk : (user?.taluk || 'Coimbatore South'),
              village: newInc.village && newInc.village !== 'Unknown' ? newInc.village : 'Local Area',
              resources: existingInc?.resources || newInc.resources || []
            };
          });
        });
        
        // 2. Fetch Analytics
        if (['state', 'collector', 'district', 'taluk'].includes(user.role)) {
          const stats = await AnalyticsService.getDashboardStats();
          
          const typeMap = {};
          const sevMap = {};
          const dayMap = { 'Mon': 0, 'Tue': 0, 'Wed': 0, 'Thu': 0, 'Fri': 0, 'Sat': 0, 'Sun': 0 };
          
          filtered.forEach(inc => {
            const cat = inc.category || 'Other';
            typeMap[cat] = (typeMap[cat] || 0) + 1;
            const sev = inc.severity || 'Medium';
            sevMap[sev] = (sevMap[sev] || 0) + 1;
            try {
              const dateStr = inc.reportedAt || inc.date;
              const d = dateStr ? new Date(dateStr) : new Date();
              const dayName = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()];
              if (dayMap[dayName] !== undefined) dayMap[dayName]++;
            } catch(e) {}
          });

          const cMap = { 'Fire': '#f97316', 'Flood': '#0ea5e9', 'Medical': '#ec4899', 'Earthquake': '#8b5cf6', 'Critical': '#ef4444', 'Severe': '#ef4444', 'High': '#f97316', 'Medium': '#eab308', 'Low': '#22c55e' };
          
          setAnalytics(prev => ({
            ...prev,
            activeIncidents: filtered.filter(i => i.status !== 'Resolved').length || stats.activeIncidents || 0,
            criticalAlerts: filtered.filter(i => ['High', 'Severe', 'Extremely Severe', 'Critical'].includes(i.severity)).length || stats.criticalIncidents || 0,
            totalIncidents: filtered.length || stats.totalIncidents || 0,
            resolvedIncidents: filtered.filter(i => i.status === 'Resolved').length || stats.resolvedIncidents || 0,
            incidentsByType: Object.keys(typeMap).map(k => ({ name: k, value: typeMap[k], color: cMap[k] || '#94a3b8' })),
            incidentsBySeverity: Object.keys(sevMap).map(k => ({ name: k, value: sevMap[k], color: cMap[k] || '#94a3b8' })),
            incidentsByDay: Object.keys(dayMap).map(k => ({ day: k, incidents: dayMap[k] }))
          }));
        }
        
        // 3. Fetch Notifications
        const notifs = await NotificationService.getNotifications(user.id);
        setNotifications(notifs);

        // 4. Fetch Approvals (Only for District/Collector/State)
        if (['district', 'collector', 'state'].includes(user.role)) {
          const pAppr = await ApprovalService.getPendingApprovals();
          setApprovals(pAppr);
        }

        // 5. Fetch Weather (if state/collector)
        if (['state', 'collector'].includes(user.role)) {
           const w = await WeatherService.getWeatherAdvisory();
           if (w) setWeather(w);
        }
        
      } catch (err) {
        console.error("Error fetching live data:", err);
      }
    };
    
    fetchLiveData();
    
    window.__triggerLiveRefresh = fetchLiveData;
    const interval = setInterval(fetchLiveData, 4000);
    return () => clearInterval(interval);

  }, [user]);

  return (
    <LiveContext.Provider value={{ 
        tick, 
        incidents, 
        districts, 
        resources, 
        analytics, 
        notifications, 
        weather, 
        approvals,
        refreshData: () => { if (window.__triggerLiveRefresh) window.__triggerLiveRefresh(); }
    }}>
      {children}
    </LiveContext.Provider>
  );
}

export const useLiveContextData = () => {
  const context = useContext(LiveContext);
  if (!context) throw new Error("useLiveContextData must be used within LiveProvider");
  return context;
};

export const useLive = () => {
  const context = useContext(LiveContext);
  return context ? context.tick : 0;
};

export const useIncidents = () => {
  const { incidents } = useLiveContextData();
  return incidents;
};
