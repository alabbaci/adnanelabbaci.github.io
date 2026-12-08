/* HeatTwin3D Dakhla - viewer
   Reads the five 3D Tiles sets written by pipeline/build.py and nothing else:
   every number on screen comes from the tiles' own metadata or from data/summary.json. */
(function () {
  'use strict';
  var C = window.Cesium;
  var $ = function (id) { return document.getElementById(id); };

  // ------------------------------------------------------------------ colours
  var INK = '#0A2327', SUN = '#FFC233', CHALK = '#F4F0E6', NONE = '#C9C5BA', GHOST = '#E3D9C2';
  var HEAT = ['#F6E7B0', '#F5C56B', '#EE9142', '#D95A2B', '#9C2A1C'];
  var PV = ['#DCEBF2', '#A9D0E2', '#6AAFD0', '#2F86B5', '#135E8C'];
  var USE = { residential: '#EBD9A7', hotel: '#E07A3F', health: '#D1495B', education: '#3D8FB5', worship: '#2A9D8F',
    commercial: '#8E6BBF', public: '#1F6F78', industrial: '#6B7785', military: '#6E7A58', ancillary: '#C9C5BA', unknown: '#A8A29A' };
  var FIT = { fits: '#2A9D8F', fits_partly: '#F2A541', too_small: '#C8553D', no_demand: '#C9C5BA', not_assessed: '#8D99AE' };
  var PATH = { solar_thermal: '#2A9D8F', central_solar: '#1F6F78', solar_partial: '#F2A541', heat_pump_pv: '#3D8FB5' };
  var CONF = { high: '#1F6F78', medium: '#8FBFC0', low: '#E9B9A5' };
  var COAST = { strip_100m: '#C8553D', marine_500m: '#4E9CC4', inland: '#EFE8D6' };
  var DENS = { candidate: '#C8312F', watch: '#F2A541', below: '#CFC4AA', no_buildings: '#EFE7D3' };
  var ROAD = '#F8F1E0', COLLECTOR = '#F07F2E', PVPANEL = '#1E4E8C';

  // ------------------------------------------------------------------ text
  var L = {
    en: {
      place: 'Dakhla', loading: 'Loading the city', loadingTiles: 'Reading the buildings',
      loadError: 'The 3D scene could not start. This viewer needs WebGL 2; try a current version of Chrome, Edge, Firefox or Safari.',
      lens: { demand: 'Demand', solar: 'Solar roofs', transition: 'Transition', evidence: 'Evidence' },
      about: 'About and method', tour: 'Show the tour', close: 'Close',
      q: {
        demand: 'How much heat and cold does each building need?',
        solar: 'Can the roof heat the water?',
        transition: 'What changes between 2025 and 2045?',
        evidence: 'How sure is each number?'
      },
      a: {
        demand: function (t) { return 'The buildings need about <b>' + t.thermal + ' GWh</b> of heat and cold a year. <b>' + t.dhwShare + ' %</b> of it is hot water. With a mean air temperature of ' + t.tmean + ' °C, cooling is ' + t.coolShare + ' % and heating ' + t.heatShare + ' %.'; },
        streets: function (t) { return 'Of ' + t.streetKm + ' km of streets, <b>' + t.candKm + ' km</b> reach the ' + t.thr + ' MWh per metre a heat network usually needs. Here the answer sits on the roofs, not under the streets.'; },
        solar: function (t) { return '<b>' + t.fits + '</b> of ' + t.n + ' roofs can carry the collectors their own hot water needs. Together, ' + t.coll + ' m² of collectors would cover <b>' + t.cover + ' %</b> of the city’s hot water, and the roof left over holds ' + t.pv + ' MWp of solar power.'; },
        transition: function (t) { return 'Roofs are equipped district by district, the sunniest hot-water yield first. Move the year or press play. On the target path, <b>' + t.roofs + '</b> roofs avoid about <b>' + t.co2 + ' t</b> of CO₂ a year by 2045.'; },
        evidence: function (t) { return 'Only <b>' + t.high + ' %</b> of buildings have a mapped height and a mapped use. For <b>' + t.assumed + ' %</b> the height is assumed. Every figure in this twin names its source and what is missing.'; }
      },
      colourBy: 'Colour the map by', layers: 'Also show', legendNote: 'Select a class to isolate it on the map.', clear: 'Show all',
      modes: { total: 'Demand per building', use: 'Building use', streets: 'Street density', fit: 'Roof fit', pv: 'Solar power', coast: 'Sea exposure',
        confidence: 'Confidence', height: 'Height source', usesrc: 'Use source', footprint: 'Footprint source' },
      layer: { panels: ['Roof panels', 'Collectors in orange, solar power in blue'], coast: ['Coastal bands', '100 m strip and 500 m salt-spray band'], sites: ['Thermal sites', 'Power station and industrial zone'], labels: ['Place names', ''] },
      assumed: 'assumed',
      cls: {
        zero: 'No modelled demand', under: 'under', over: 'over', to: 'to', noPv: 'No roof space for solar power',
        use: { residential: 'Housing', hotel: 'Hotel', health: 'Health', education: 'School', worship: 'Mosque', commercial: 'Shops and offices', public: 'Public building', industrial: 'Industry', military: 'Military', ancillary: 'Shed or kiosk', unknown: 'Large, use not mapped' },
        fit: { fits: 'Roof covers the need', fits_partly: 'Roof covers part of it', too_small: 'Roof too small', no_demand: 'No hot water demand', not_assessed: 'Not assessed' },
        path: { solar_thermal: 'Solar water heater', central_solar: 'Central solar plant', solar_partial: 'Solar, part of the need', heat_pump_pv: 'Heat pump with solar power', pv_only: 'Solar power only', waiting: 'Not equipped yet', out: 'No roof to equip', no_demand: 'No hot water demand', not_assessed: 'Not assessed' },
        conf: { high: 'High: height and use mapped', medium: 'Medium: one of them mapped', low: 'Low: both assumed' },
        confShort: { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' },
        coast: { strip_100m: 'Within 100 m of the sea', marine_500m: 'Salt-spray band, up to 500 m', inland: 'Inland' },
        dens: { candidate: 'Network candidate', watch: 'Worth watching', below: 'Too thin for a network', no_buildings: 'No buildings alongside' },
        height: { mapped: 'Storeys or height mapped', assumed: 'Assumed two storeys' },
        usesrc: { osm_tag: 'Mapped on the building', place_poi: 'From a place inside it', land_use: 'From the land use around it', assumed: 'Assumed housing' },
        footprint: { osm: 'Drawn by OpenStreetMap mappers', ml: 'Detected from imagery' },
        road: { primary: 'Main road', secondary: 'Secondary road', tertiary: 'Local main road', residential: 'Residential street', unclassified: 'Minor road', living_street: 'Living street', service: 'Service road' },
        site: { power_station: 'Power station', industrial_zone: 'Industrial zone' }
      },
      mini: {
        split: 'Where the demand goes', dhw: 'Hot water', cool: 'Cooling', heat: 'Heating',
        sun: function (g) { return 'Sun on a collector tilted 25°: <b>' + g + ' kWh</b> per m² a year, steady in every month.'; },
        months: ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'],
        dens: function (p, m) { return 'Half of the streets carry less than <b>' + p + ' MWh</b> per metre a year. The densest reaches ' + m + '.'; }
      },
      foot: 'Model values for planning discussion, not measurements.', footLink: 'How the numbers are made',
      hint: 'Select a building to see its numbers',
      card: {
        fly: 'Fly here', gStreet: function (thr) { return 'MWh per metre a year. A network needs about ' + thr + '.'; },
        building: 'Building', street: 'Street', zone: 'Coastal band', site: 'Thermal site', near: 'on', unnamed: 'Building', unnamedStreet: 'Unnamed street',
        demand: 'Heat and cold a year', dhwShare: 'of it is hot water', collector: 'Collectors on the roof', collectorOf: function (n) { return 'of ' + n + ' m² needed'; },
        pv: 'Solar power on the rest', cover: 'Hot water from the roof', noDemand: 'not modelled',
        secDemand: 'Demand', secRoof: 'Roof', secPlan: 'Transition', secSource: 'Where this comes from',
        rows: {
          use: 'Use', residents: 'Residents, estimated', floor: 'Floor area', storeys: 'Storeys', height: 'Height', dhw: 'Hot water', cool: 'Cooling', heat: 'Heating',
          slots: 'Panel slots that fit', need: 'Collector area needed', placed: 'Collector area placed', solarHeat: 'Solar heat', cover: 'Share of hot water covered',
          pvKwp: 'Solar power', pvYield: 'Solar power yield', shade: 'Taller neighbour within 15 m', coast: 'Sea exposure', dist: 'Distance to the sea',
          path: 'Supply path', yearTarget: 'Equipped on the target path', yearTrend: 'Equipped on the trend path', never: 'not by 2045',
          source: 'Source', confidence: 'Confidence', gaps: 'What is assumed or missing',
          cls: 'Road class', length: 'Length', buildings: 'Buildings alongside', thermal: 'Demand alongside', density: 'Demand per metre',
          area: 'Area', legal: 'Legal reference', kind: 'Kind', siteHeat: 'Heat output', notReported: 'not reported publicly'
        },
        yes: 'yes', no: 'no',
        verdict: {
          fits: function (r) { return r.collector + ' m² of collectors on this roof cover ' + r.cover + ' % of its hot water.'; },
          fits_partly: function (r) { return 'The roof holds ' + r.collector + ' m² of collectors, enough for ' + r.cover + ' % of the hot water.'; },
          too_small: function () { return 'The roof is too small for a collector. A heat pump fed by solar power from elsewhere is the modelled path.'; },
          no_demand: function () { return 'No hot water demand is modelled here, so no collector is placed.'; },
          not_assessed: function () { return 'Demand is not modelled for this building: its process and occupancy are not public.'; },
          street: { candidate: 'Dense enough to study a shared heat or cold network.', watch: 'Above half the usual network threshold. Worth a second look if a large user connects.', below: 'Too little demand per metre for a network to pay.', no_buildings: 'No modelled building within 25 m.' },
          zone: { strip_100m: 'New building is not allowed in the 100 m coastal strip. Existing buildings are not judged here.', marine_500m: 'Salt spray is assumed up to 500 m from the sea. Collectors and fixings should be marine grade.' },
          site: { power_station: 'A thermal power station rejects heat, but how much and when is not public.', industrial_zone: 'Fish processing and cold stores use heat and cold. No figures are public.' }
        }
      },
      dock: {
        title: 'Roofs equipped', sub: 'An illustration of two speeds, not a programme of any authority', target: 'Target', trend: 'Trend', play: 'Play', pause: 'Pause',
        roofs: 'Roofs equipped', sunWater: 'Hot water from the sun', pv: 'Solar power installed', co2: 'CO₂ avoided a year', butane: function (t) { return t + ' t of butane saved'; }
      },
      tools: { home: 'Back to the city', top: 'Look straight down', tilt: 'Tilt the view', zin: 'Zoom in', zout: 'Zoom out', sun: 'Sun and shadows', full: 'Full screen', deckHide: 'Hide the charts', deckShow: 'Show the charts' },
      sun: { title: 'Sun and shadows', shadows: 'Cast shadows', day: 'Day', hour: 'Time', jun: '21 June', mar: '21 March', dec: '21 December', note: 'For looking only. The yields use yearly irradiation and no shading model.' },
      tourSteps: [
        ['A heat twin for a city that hardly heats', 'In Dakhla the thermal question is hot water, some cooling and a great deal of sun. Each view answers one question about it. Select any building for its numbers.'],
        ['Solar roofs', 'Every roof is laid out with the collectors its own hot water needs. What is left over goes to solar power.'],
        ['Transition', 'Run the years 2025 to 2045 and watch roofs fill in, on a target path and a slower trend.'],
        ['Evidence', 'Most heights here are assumed. This tab shows which numbers rest on mapped facts and which on assumptions.']
      ],
      next: 'Next', done: 'Start exploring', skip: 'Skip', step: function (i, n) { return i + ' of ' + n; },
      panelOpen: 'Legend and layers',
      ui: { buildings: 'buildings', search: 'Search a building, street or place', noResult: 'Nothing by that name', place: 'Place', mean: 'mean air', views: 'Views' },
      over: {
        kind: 'City overview',
        gDemand: function (g) { return 'of ' + g + ' GWh a year is hot water'; },
        gSolar: 'of the city’s hot water from roof collectors',
        gTransition: function (n, y, p) { return 'of ' + n + ' roofs equipped in ' + y + ', ' + p.toLowerCase() + ' path'; },
        gEvidence: 'of buildings have a mapped height and use',
        pop: 'Residents, 2024 census', perPerson: 'Hot water a person a year', tmean: 'Mean air temperature',
        collectors: 'Collectors that fit', solarHeat: 'Solar heat a year', pv: 'Solar power on the rest', pvYield: 'Solar power a year',
        osm: 'Footprints drawn by mappers', ml: 'Footprints detected from imagery', hAssumed: 'Heights assumed', uAssumed: 'Uses assumed',
        top: 'Largest users', sunMonths: 'Sun by month', missingTitle: 'What is missing',
        missing: ['No metered consumption: every demand figure is a model value.', 'Footprints detected from imagery sometimes merge a whole block.', 'Industry, fishing, cold stores and military sites are not assessed.', 'Terrain is not shown: the city stands on flat ground.']
      },
      deck: {
        aTitle: 'Who needs the heat', aTop: function (p) { return 'The largest 10 % of buildings hold ' + p + ' % of the demand'; }, aAxis: 'of buildings, largest first',
        bTitle: 'Sun on a collector, by month', bUnit: 'kWh per m² a year', bKey1: 'Length: sun', bKey2: 'Colour: cooling need', cdd: 'cooling degree days', roseAlt: 'Sun on a collector and cooling need, month by month',
        dTitle: 'Check before relying on it', dShare: function (p) { return p + ' % of buildings'; },
        dRows: { height: 'Heights assumed', ml: 'Footprints from imagery', use: 'Uses assumed', none: 'Demand not modelled' }
      },
      unit: { year: 'a year', kwh: 'kWh', mwh: 'MWh', gwh: 'GWh', m2: 'm²', m: 'm', km: 'km', ha: 'ha', kwp: 'kWp', mwp: 'MWp', t: 't', perM: 'MWh per m' }
    },
    fr: {
      place: 'Dakhla', loading: 'Chargement de la ville', loadingTiles: 'Lecture des bâtiments',
      loadError: 'La scène 3D n’a pas pu démarrer. Cette visionneuse demande WebGL 2 ; essayez une version récente de Chrome, Edge, Firefox ou Safari.',
      lens: { demand: 'Besoins', solar: 'Toits solaires', transition: 'Transition', evidence: 'Fiabilité' },
      about: 'À propos et méthode', tour: 'Revoir la visite', close: 'Fermer',
      q: {
        demand: 'De combien de chaleur et de froid chaque bâtiment a-t-il besoin ?',
        solar: 'Le toit peut-il chauffer l’eau ?',
        transition: 'Qu’est-ce qui change entre 2025 et 2045 ?',
        evidence: 'Quelle confiance accorder à chaque chiffre ?'
      },
      a: {
        demand: function (t) { return 'Les bâtiments demandent environ <b>' + t.thermal + ' GWh</b> de chaleur et de froid par an. <b>' + t.dhwShare + ' %</b> vont à l’eau chaude. Avec une température moyenne de ' + t.tmean + ' °C, la climatisation pèse ' + t.coolShare + ' % et le chauffage ' + t.heatShare + ' %.'; },
        streets: function (t) { return 'Sur ' + t.streetKm + ' km de rues, <b>' + t.candKm + ' km</b> atteignent les ' + t.thr + ' MWh par mètre qu’exige d’ordinaire un réseau de chaleur. Ici, la réponse est sur les toits, pas sous les rues.'; },
        solar: function (t) { return '<b>' + t.fits + '</b> toits sur ' + t.n + ' peuvent porter les capteurs que demande leur propre eau chaude. Ensemble, ' + t.coll + ' m² de capteurs couvriraient <b>' + t.cover + ' %</b> de l’eau chaude de la ville, et le reste des toits accueille ' + t.pv + ' MWc de photovoltaïque.'; },
        transition: function (t) { return 'Les toits sont équipés quartier par quartier, les meilleurs rendements d’abord. Déplacez l’année ou lancez la lecture. Sur la trajectoire cible, <b>' + t.roofs + '</b> toits évitent environ <b>' + t.co2 + ' t</b> de CO₂ par an en 2045.'; },
        evidence: function (t) { return 'Seuls <b>' + t.high + ' %</b> des bâtiments ont une hauteur et un usage cartographiés. Pour <b>' + t.assumed + ' %</b>, la hauteur est supposée. Chaque chiffre de ce jumeau cite sa source et ce qui manque.'; }
      },
      colourBy: 'Colorer la carte selon', layers: 'Afficher aussi', legendNote: 'Choisissez une classe pour l’isoler sur la carte.', clear: 'Tout afficher',
      modes: { total: 'Besoin par bâtiment', use: 'Usage', streets: 'Densité par rue', fit: 'Capacité du toit', pv: 'Photovoltaïque', coast: 'Exposition marine',
        confidence: 'Confiance', height: 'Source de la hauteur', usesrc: 'Source de l’usage', footprint: 'Source de l’emprise' },
      layer: { panels: ['Panneaux en toiture', 'Capteurs en orange, photovoltaïque en bleu'], coast: ['Bandes littorales', 'Bande des 100 m et bande d’embruns de 500 m'], sites: ['Sites thermiques', 'Centrale et zone industrielle'], labels: ['Noms de lieux', ''] },
      assumed: 'hypothèse',
      cls: {
        zero: 'Pas de besoin modélisé', under: 'moins de', over: 'plus de', to: 'à', noPv: 'Pas de place pour le photovoltaïque',
        use: { residential: 'Logement', hotel: 'Hôtel', health: 'Santé', education: 'École', worship: 'Mosquée', commercial: 'Commerces et bureaux', public: 'Bâtiment public', industrial: 'Industrie', military: 'Militaire', ancillary: 'Abri ou kiosque', unknown: 'Grand, usage non cartographié' },
        fit: { fits: 'Le toit couvre le besoin', fits_partly: 'Le toit en couvre une partie', too_small: 'Toit trop petit', no_demand: 'Pas de besoin d’eau chaude', not_assessed: 'Non évalué' },
        path: { solar_thermal: 'Chauffe-eau solaire', central_solar: 'Installation solaire centrale', solar_partial: 'Solaire, une partie du besoin', heat_pump_pv: 'Pompe à chaleur et photovoltaïque', pv_only: 'Photovoltaïque seul', waiting: 'Pas encore équipé', out: 'Pas de toit à équiper', no_demand: 'Pas de besoin d’eau chaude', not_assessed: 'Non évalué' },
        conf: { high: 'Élevée : hauteur et usage cartographiés', medium: 'Moyenne : l’un des deux cartographié', low: 'Faible : les deux supposés' },
        confShort: { high: 'Confiance élevée', medium: 'Confiance moyenne', low: 'Confiance faible' },
        coast: { strip_100m: 'À moins de 100 m de la mer', marine_500m: 'Bande d’embruns, jusqu’à 500 m', inland: 'Intérieur' },
        dens: { candidate: 'Candidate à un réseau', watch: 'À surveiller', below: 'Trop peu dense pour un réseau', no_buildings: 'Aucun bâtiment le long' },
        height: { mapped: 'Étages ou hauteur cartographiés', assumed: 'Deux étages supposés' },
        usesrc: { osm_tag: 'Cartographié sur le bâtiment', place_poi: 'D’après un lieu à l’intérieur', land_use: 'D’après l’occupation du sol', assumed: 'Logement supposé' },
        footprint: { osm: 'Dessinée par les contributeurs OpenStreetMap', ml: 'Détectée sur imagerie' },
        road: { primary: 'Route principale', secondary: 'Route secondaire', tertiary: 'Rue principale', residential: 'Rue résidentielle', unclassified: 'Voie mineure', living_street: 'Zone de rencontre', service: 'Voie de service' },
        site: { power_station: 'Centrale électrique', industrial_zone: 'Zone industrielle' }
      },
      mini: {
        split: 'Répartition du besoin', dhw: 'Eau chaude', cool: 'Climatisation', heat: 'Chauffage',
        sun: function (g) { return 'Soleil sur un capteur incliné à 25° : <b>' + g + ' kWh</b> par m² et par an, régulier tous les mois.'; },
        months: ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'],
        dens: function (p, m) { return 'La moitié des rues portent moins de <b>' + p + ' MWh</b> par mètre et par an. La plus dense atteint ' + m + '.'; }
      },
      foot: 'Valeurs de modèle pour la discussion, pas des mesures.', footLink: 'Comment les chiffres sont établis',
      hint: 'Choisissez un bâtiment pour voir ses chiffres',
      card: {
        fly: 'Y aller', gStreet: function (thr) { return 'MWh par mètre et par an. Un réseau en demande environ ' + thr + '.'; },
        building: 'Bâtiment', street: 'Rue', zone: 'Bande littorale', site: 'Site thermique', near: '', unnamed: 'Bâtiment', unnamedStreet: 'Rue sans nom',
        demand: 'Chaleur et froid par an', dhwShare: 'dont eau chaude', collector: 'Capteurs sur le toit', collectorOf: function (n) { return 'sur ' + n + ' m² nécessaires'; },
        pv: 'Photovoltaïque sur le reste', cover: 'Eau chaude fournie par le toit', noDemand: 'non modélisé',
        secDemand: 'Besoin', secRoof: 'Toit', secPlan: 'Transition', secSource: 'D’où vient ce chiffre',
        rows: {
          use: 'Usage', residents: 'Habitants, estimation', floor: 'Surface de plancher', storeys: 'Étages', height: 'Hauteur', dhw: 'Eau chaude', cool: 'Climatisation', heat: 'Chauffage',
          slots: 'Emplacements de panneaux', need: 'Surface de capteurs nécessaire', placed: 'Surface de capteurs posée', solarHeat: 'Chaleur solaire', cover: 'Part de l’eau chaude couverte',
          pvKwp: 'Photovoltaïque', pvYield: 'Production photovoltaïque', shade: 'Voisin plus haut à moins de 15 m', coast: 'Exposition marine', dist: 'Distance à la mer',
          path: 'Solution retenue', yearTarget: 'Équipé sur la trajectoire cible', yearTrend: 'Équipé sur la trajectoire tendancielle', never: 'pas avant 2045',
          source: 'Source', confidence: 'Confiance', gaps: 'Ce qui est supposé ou manquant',
          cls: 'Type de voie', length: 'Longueur', buildings: 'Bâtiments le long', thermal: 'Besoin le long', density: 'Besoin par mètre',
          area: 'Surface', legal: 'Référence légale', kind: 'Type', siteHeat: 'Chaleur produite', notReported: 'non publiée'
        },
        yes: 'oui', no: 'non',
        verdict: {
          fits: function (r) { return r.collector + ' m² de capteurs sur ce toit couvrent ' + r.cover + ' % de son eau chaude.'; },
          fits_partly: function (r) { return 'Le toit accueille ' + r.collector + ' m² de capteurs, de quoi couvrir ' + r.cover + ' % de l’eau chaude.'; },
          too_small: function () { return 'Le toit est trop petit pour un capteur. La solution modélisée est une pompe à chaleur alimentée par du photovoltaïque posé ailleurs.'; },
          no_demand: function () { return 'Aucun besoin d’eau chaude n’est modélisé ici ; aucun capteur n’est posé.'; },
          not_assessed: function () { return 'Le besoin de ce bâtiment n’est pas modélisé : son activité et son occupation ne sont pas publiques.'; },
          street: { candidate: 'Assez dense pour étudier un réseau de chaleur ou de froid.', watch: 'Au-dessus de la moitié du seuil habituel. À revoir si un gros consommateur se raccorde.', below: 'Trop peu de besoin par mètre pour rentabiliser un réseau.', no_buildings: 'Aucun bâtiment modélisé à moins de 25 m.' },
          zone: { strip_100m: 'Toute construction nouvelle est interdite dans la bande littorale de 100 m. Les bâtiments existants ne sont pas jugés ici.', marine_500m: 'Les embruns sont supposés jusqu’à 500 m de la mer. Capteurs et fixations de qualité marine conseillés.' },
          site: { power_station: 'Une centrale thermique rejette de la chaleur, mais ni la quantité ni les horaires ne sont publics.', industrial_zone: 'La transformation du poisson et les entrepôts frigorifiques consomment chaleur et froid. Aucun chiffre n’est public.' }
        }
      },
      dock: {
        title: 'Toits équipés', sub: 'Illustration de deux rythmes, pas un programme d’une autorité', target: 'Cible', trend: 'Tendance', play: 'Lecture', pause: 'Pause',
        roofs: 'Toits équipés', sunWater: 'Eau chaude solaire', pv: 'Photovoltaïque installé', co2: 'CO₂ évité par an', butane: function (t) { return t + ' t de butane économisées'; }
      },
      tools: { home: 'Revenir à la ville', top: 'Vue à la verticale', tilt: 'Incliner la vue', zin: 'Zoom avant', zout: 'Zoom arrière', sun: 'Soleil et ombres', full: 'Plein écran', deckHide: 'Masquer les graphiques', deckShow: 'Afficher les graphiques' },
      sun: { title: 'Soleil et ombres', shadows: 'Ombres portées', day: 'Jour', hour: 'Heure', jun: '21 juin', mar: '21 mars', dec: '21 décembre', note: 'Pour l’œil seulement. Les rendements utilisent l’irradiation annuelle, sans modèle d’ombrage.' },
      tourSteps: [
        ['Un jumeau thermique pour une ville qui chauffe à peine', 'À Dakhla, la question thermique tient à l’eau chaude, à un peu de climatisation et à beaucoup de soleil. Chaque vue répond à une question. Choisissez un bâtiment pour voir ses chiffres.'],
        ['Toits solaires', 'Chaque toit reçoit les capteurs que demande sa propre eau chaude. Le reste va au photovoltaïque.'],
        ['Transition', 'Faites défiler les années 2025 à 2045 et regardez les toits s’équiper, sur une trajectoire cible et une tendance plus lente.'],
        ['Fiabilité', 'Ici, la plupart des hauteurs sont supposées. Cet onglet montre quels chiffres reposent sur des faits cartographiés et lesquels sur des hypothèses.']
      ],
      next: 'Suivant', done: 'Explorer', skip: 'Passer', step: function (i, n) { return i + ' sur ' + n; },
      panelOpen: 'Légende et couches',
      ui: { buildings: 'bâtiments', search: 'Chercher un bâtiment, une rue ou un lieu', noResult: 'Rien à ce nom', place: 'Lieu', mean: 'air, moyenne', views: 'Vues' },
      over: {
        kind: 'Vue d’ensemble',
        gDemand: function (g) { return 'des ' + g + ' GWh annuels vont à l’eau chaude'; },
        gSolar: 'de l’eau chaude de la ville fournie par les capteurs en toiture',
        gTransition: function (n, y, p) { return 'des ' + n + ' toits équipés en ' + y + ', trajectoire ' + p.toLowerCase(); },
        gEvidence: 'des bâtiments ont une hauteur et un usage cartographiés',
        pop: 'Habitants, recensement 2024', perPerson: 'Eau chaude par personne et par an', tmean: 'Température moyenne de l’air',
        collectors: 'Capteurs qui tiennent', solarHeat: 'Chaleur solaire par an', pv: 'Photovoltaïque sur le reste', pvYield: 'Production photovoltaïque par an',
        osm: 'Emprises dessinées par les contributeurs', ml: 'Emprises détectées sur imagerie', hAssumed: 'Hauteurs supposées', uAssumed: 'Usages supposés',
        top: 'Plus gros consommateurs', sunMonths: 'Soleil mois par mois', missingTitle: 'Ce qui manque',
        missing: ['Aucune consommation mesurée : tout besoin est une valeur de modèle.', 'Les emprises détectées sur imagerie regroupent parfois un îlot entier.', 'Industrie, pêche, entrepôts frigorifiques et sites militaires ne sont pas évalués.', 'Le relief n’est pas représenté : la ville est posée sur un sol plat.']
      },
      deck: {
        aTitle: 'Qui a besoin de chaleur', aTop: function (p) { return 'Les 10 % de bâtiments les plus gros portent ' + p + ' % du besoin'; }, aAxis: 'des bâtiments, du plus gros au plus petit',
        bTitle: 'Soleil sur un capteur, par mois', bUnit: 'kWh par m² et par an', bKey1: 'Longueur : soleil', bKey2: 'Couleur : besoin de froid', cdd: 'degrés-jours de froid', roseAlt: 'Soleil sur un capteur et besoin de froid, mois par mois',
        dTitle: 'À vérifier avant de s’y fier', dShare: function (p) { return p + ' % des bâtiments'; },
        dRows: { height: 'Hauteurs supposées', ml: 'Emprises issues de l’imagerie', use: 'Usages supposés', none: 'Besoin non modélisé' }
      },
      unit: { year: 'par an', kwh: 'kWh', mwh: 'MWh', gwh: 'GWh', m2: 'm²', m: 'm', km: 'km', ha: 'ha', kwp: 'kWc', mwp: 'MWc', t: 't', perM: 'MWh par m' }
    }
  };

  // data-gap phrases written by the pipeline, in French
  var GAP_FR = {
    'flat roof assumed': 'toit plat supposé',
    'half of the panel slots left free': 'la moitié des emplacements laissée libre',
    'no shading model': 'pas de modèle d’ombrage',
    'hot water, cooling and heating are model values (ASSUMPTION)': 'eau chaude, climatisation et chauffage sont des valeurs de modèle (HYPOTHÈSE)',
    'residents: municipal population distributed by floor area': 'habitants : population communale répartie selon la surface de plancher',
    'height assumed: 2 storeys x 3 m': 'hauteur supposée : 2 étages x 3 m',
    'footprint detected from imagery (may merge a whole block)': 'emprise détectée sur imagerie (peut regrouper tout un îlot)',
    'use taken from the land-use polygon around it': 'usage repris de l’occupation du sol environnante',
    'coast distance from the OpenStreetMap coastline, not the legal littoral limit': 'distance à la côte mesurée depuis le trait de côte OpenStreetMap, pas depuis la limite légale du littoral',
    'height = mapped storeys x 3 m': 'hauteur = étages cartographiés x 3 m',
    'use assumed residential (not mapped)': 'usage supposé résidentiel (non cartographié)',
    'large footprint, use not mapped': 'grande emprise, usage non cartographié',
    'demand not modelled: process and occupancy unknown': 'besoin non modélisé : activité et occupation inconnues',
    'taller neighbour within 15 m: roof may be shaded': 'voisin plus haut à moins de 15 m : toit peut-être ombragé',
    'use taken from a place mapped inside the footprint': 'usage repris d’un lieu cartographié dans l’emprise',
    'demand of buildings within 25 m shared between the streets they touch': 'besoin des bâtiments à moins de 25 m réparti entre les rues qu’ils touchent',
    'a screening value, not a network design': 'valeur de repérage, pas un dimensionnement de réseau',
    'service road: drawn for orientation, not screened': 'voie de service : dessinée pour le repérage, non évaluée',
    'measured from the OpenStreetMap coastline, not the legal landward limit of the littoral': 'mesurée depuis le trait de côte OpenStreetMap, pas depuis la limite légale du littoral',
    'existing buildings in the strip are not judged': 'les bâtiments existants dans la bande ne sont pas jugés',
    'band width 500 m is an ASSUMPTION': 'la largeur de 500 m est une HYPOTHÈSE',
    'marine-grade collectors and fixings advised': 'capteurs et fixations de qualité marine conseillés',
    'waste heat not reported publicly': 'chaleur fatale non publiée',
    'fuel, output and running hours unknown': 'combustible, puissance et heures de marche inconnus',
    'process heat and cold (fish processing, cold stores) not reported publicly': 'chaleur et froid de procédé (poisson, entrepôts frigorifiques) non publiés'
  };

  // ------------------------------------------------------------------ state
  var LENSES = ['demand', 'solar', 'transition', 'evidence'];
  var MODES = { demand: ['total', 'use', 'streets'], solar: ['fit', 'pv', 'coast'], transition: ['plan'], evidence: ['confidence', 'height', 'usesrc', 'footprint'] };
  var qs = new URLSearchParams(location.search);
  var state = {
    lang: qs.get('lang') === 'fr' ? 'fr' : (qs.get('lang') === 'en' ? 'en' : ((navigator.language || 'en').slice(0, 2) === 'fr' ? 'fr' : 'en')),
    lens: LENSES.indexOf(qs.get('lens')) >= 0 ? qs.get('lens') : 'demand',
    mode: { demand: 'total', solar: 'fit', transition: 'plan', evidence: 'confidence' },
    year: Math.min(2045, Math.max(2025, parseInt(qs.get('year'), 10) || 2035)),
    path: qs.get('path') === 'trend' ? 'trend' : 'target',
    filter: {}, sel: null,
    layers: { panels: false, coast: false, sites: true, labels: true },
    sun: { shadows: true, day: 'mar', hour: 10.5 },
    top: false, playing: false, deck: true
  };
  try { if (localStorage.getItem('heattwin-dakhla-deck') === '0') state.deck = false; } catch (e) { /* storage may be closed */ }
  if (qs.get('mode') && MODES[state.lens].indexOf(qs.get('mode')) >= 0) state.mode[state.lens] = qs.get('mode');

  var t = L[state.lang];
  var summary, basemap, widget, scene, ts = {}, rows = { buildings: [], streets: [] }, byId = {}, labels, silhouette, playTimer;

  // ------------------------------------------------------------------ helpers
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function nf(v, d) { return new Intl.NumberFormat(state.lang === 'fr' ? 'fr-FR' : 'en-GB', { maximumFractionDigits: d || 0, minimumFractionDigits: 0 }).format(v).replace(/\u202f/g, '\u00a0'); }
  function energy(kwh) {
    if (kwh >= 1e6) return [nf(kwh / 1e6, kwh >= 1e7 ? 1 : 2), t.unit.gwh];
    if (kwh >= 1e4) return [nf(kwh / 1e3, kwh >= 1e5 ? 0 : 1), t.unit.mwh];
    return [nf(kwh, 0), t.unit.kwh];
  }
  function energyText(kwh) { var e = energy(kwh); return e[0] + ' ' + e[1]; }
  function mwhLabel(kwh) { return nf(kwh / 1000, kwh < 10000 ? 1 : 0); }
  function icon(name) {
    var p = {
      info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
      tour: '<path d="M5 20V4M5 5h11l-2 3.5L16 12H5"/>',
      close: '<path d="M6 6l12 12M18 6L6 18"/>',
      chev: '<path d="M6 9l6 6 6-6"/>',
      home: '<path d="M4 11l8-7 8 7M6 10v9h12v-9"/>',
      top: '<rect x="5" y="5" width="14" height="14" rx="1.5"/><path d="M5 12h14M12 5v14"/>',
      tilt: '<path d="M3 17l9-5 9 5-9 4zM12 12V4M9 6.5L12 4l3 2.5"/>',
      plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
      sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
      full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
      play: '<path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/>',
      pause: '<path d="M8 5v14M16 5v14" stroke-width="3"/>',
      thermo: '<path d="M10 14.5V5a2 2 0 014 0v9.5a4 4 0 11-4 0z"/><path d="M12 9v8"/>',
      flame: '<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 01-10 0c0-2 1-3.2 2-4.2.4 1.6 1.2 2.4 2 2.7-.5-3 .2-6 1-8.5z"/>',
      roof: '<path d="M3 20v-9l7-4.5 7 4.5v9zM8 20v-5h4v5"/><circle cx="19" cy="5" r="2.2"/>',
      trend: '<path d="M4 19h16M5 15l4-4 3.5 3L19 7M15 7h4v4"/>',
      shield: '<path d="M12 3l7 3v5.5c0 4.2-2.9 7.6-7 9.5-4.1-1.9-7-5.3-7-9.5V6z"/><path d="M9 12l2.2 2.2L15.2 10"/>',
      grid: '<rect x="4" y="6" width="16" height="12" rx="1.5"/><path d="M4 12h16M9.3 6v12M14.7 6v12"/>',
      wave: '<path d="M3 9c2 0 2-1.5 4.5-1.5S10 9 12 9s2-1.5 4.5-1.5S19 9 21 9M3 15c2 0 2-1.5 4.5-1.5S10 15 12 15s2-1.5 4.5-1.5S19 15 21 15"/>',
      plant: '<path d="M4 20V10l5 3v-3l5 3V5h4v15zM8 20v-3M12 20v-3M16 20v-3"/>',
      tag: '<path d="M4 18l4.2-11h1.6L14 18M5.6 14h6.8"/><path d="M20 12.2V18M20 15a2.4 2.4 0 10-4.8 0 2.4 2.4 0 004.8 0z"/>',
      target: '<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="1.5"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>',
      alert: '<path d="M12 4l9 15.5H3z"/><path d="M12 10v4.5M12 17v.5"/>',
      chart: '<path d="M4 20h16M7 20v-6M12 20V6M17 20v-9"/>'
    }[name];
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  }
  function col(hex, a) { return 'color("' + hex + '"' + (a == null ? '' : ', ' + a) + ')'; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }
  function syncUrl() {
    try {
      var p = new URLSearchParams();
      p.set('lang', state.lang); p.set('lens', state.lens);
      if (state.lens === 'transition') { p.set('year', state.year); p.set('path', state.path); } else p.set('mode', state.mode[state.lens]);
      history.replaceState(null, '', location.pathname + '?' + p.toString());
    } catch (e) { /* embedded pages may not allow it */ }
  }

  // ------------------------------------------------------------------ classes of the active colouring
  function eq(prop, value, label, color) {
    return { id: value, label: label, color: color, expr: '${' + prop + '} === "' + value + '"', test: function (r) { return r[prop] === value; } };
  }
  function ramp(prop, breaks, colors, zeroLabel, zeroColor) {
    var out = [];
    for (var k = breaks.length; k >= 0; k--) {
      (function (k) {
        var lo = k === 0 ? 0 : breaks[k - 1], hi = k === breaks.length ? Infinity : breaks[k];
        var label = k === 0 ? t.cls.under + ' ' + mwhLabel(hi) + ' ' + t.unit.mwh : (hi === Infinity ? t.cls.over + ' ' + mwhLabel(lo) + ' ' + t.unit.mwh : mwhLabel(lo) + ' ' + t.cls.to + ' ' + mwhLabel(hi) + ' ' + t.unit.mwh);
        out.push({
          id: 'c' + k, label: label, color: colors[k],
          expr: '(${' + prop + '} ' + (k === 0 ? '> 0' : '>= ' + lo) + ')' + (hi === Infinity ? '' : ' && (${' + prop + '} < ' + hi + ')'),
          test: function (r) { return (k === 0 ? r[prop] > 0 : r[prop] >= lo) && r[prop] < hi; }
        });
      })(k);
    }
    out.push({ id: 'zero', label: zeroLabel, color: zeroColor, expr: '${' + prop + '} <= 0', test: function (r) { return !(r[prop] > 0); } });
    return out;
  }
  function modeDef() {
    var m = state.mode[state.lens], c = t.cls, y = state.year, yp = state.path === 'trend' ? 'equip_year_trend' : 'equip_year';
    switch (m) {
      case 'total': return { layer: 'buildings', unit: t.unit.year, classes: ramp('thermal_kwh_a', summary.breaks.thermal_kwh_a, HEAT, c.zero, NONE) };
      case 'use': return { layer: 'buildings', classes: Object.keys(USE).map(function (k) { return eq('function_group', k, c.use[k], USE[k]); }) };
      case 'streets': return { layer: 'streets', classes: ['candidate', 'watch', 'below', 'no_buildings'].map(function (k) { return eq('density_class', k, c.dens[k], DENS[k]); }) };
      case 'fit': return { layer: 'buildings', classes: Object.keys(FIT).map(function (k) { return eq('solar_fit', k, c.fit[k], FIT[k]); }) };
      case 'pv': return { layer: 'buildings', unit: t.unit.year, classes: ramp('pv_kwh_a', summary.breaks.pv_kwh_a, PV, c.noPv, NONE) };
      case 'coast': return { layer: 'buildings', classes: Object.keys(COAST).map(function (k) { return eq('coast_class', k, c.coast[k], COAST[k]); }) };
      case 'confidence': return { layer: 'buildings', classes: ['high', 'medium', 'low'].map(function (k) { return eq('confidence', k, c.conf[k], CONF[k]); }) };
      case 'height': return { layer: 'buildings', classes: [
        { id: 'mapped', label: c.height.mapped, color: CONF.high, expr: '${height_source} !== "assumed"', test: function (r) { return r.height_source !== 'assumed'; } },
        { id: 'assumed', label: c.height.assumed, color: CONF.low, expr: '${height_source} === "assumed"', test: function (r) { return r.height_source === 'assumed'; } }] };
      case 'usesrc': return { layer: 'buildings', classes: [['osm_tag', CONF.high], ['place_poi', CONF.medium], ['land_use', '#D8C9A3'], ['assumed', CONF.low]].map(function (k) { return eq('function_source', k[0], c.usesrc[k[0]], k[1]); }) };
      case 'footprint': return { layer: 'buildings', classes: [
        { id: 'osm', label: c.footprint.osm, color: CONF.high, expr: '!regExp("Microsoft").test(${source})', test: function (r) { return String(r.source).indexOf('Microsoft') < 0; } },
        { id: 'ml', label: c.footprint.ml, color: CONF.low, expr: 'regExp("Microsoft").test(${source})', test: function (r) { return String(r.source).indexOf('Microsoft') >= 0; } }] };
      default: // the transition plan at the chosen year
        // a roof is in the programme when the target path ever reaches it; roofs without hot water demand get solar power only
        var noHw = '((${supply_path} === "no_demand") || (${supply_path} === "not_assessed"))';
        var isNoHw = function (r) { return r.supply_path === 'no_demand' || r.supply_path === 'not_assessed'; };
        var list = Object.keys(PATH).map(function (k) {
          return { id: k, label: c.path[k], color: PATH[k], expr: '(${' + yp + '} <= ' + y + ') && (${supply_path} === "' + k + '")', test: function (r) { return r[yp] <= y && r.supply_path === k; } };
        });
        list.push({ id: 'pv_only', label: c.path.pv_only, color: PVPANEL, expr: '(${' + yp + '} <= ' + y + ') && ' + noHw, test: function (r) { return r[yp] <= y && isNoHw(r); } });
        list.push({ id: 'waiting', label: c.path.waiting, color: CHALK, expr: '(${' + yp + '} > ' + y + ') && (${equip_year} < 9999)', test: function (r) { return r[yp] > y && r.equip_year < 9999; } });
        list.push({ id: 'out', label: c.path.out, color: NONE, expr: '${equip_year} >= 9999', test: function (r) { return r.equip_year >= 9999; } });
        return { layer: 'buildings', classes: list };
    }
  }

  // ------------------------------------------------------------------ styles
  function applyStyles() {
    if (!ts.buildings) return;
    var def = modeDef(), active = Object.keys(state.filter).length > 0, sel = state.sel;
    function conds(layer, idProp, fallback) {
      var out = [];
      if (sel && sel.layer === layer) out.push(['${' + idProp + '} === "' + sel.id + '"', col(SUN)]);
      if (def.layer === layer) {
        def.classes.forEach(function (c) { if (!active || state.filter[c.id]) out.push([c.expr, col(c.color)]); });
        out.push(['true', col(active ? GHOST : fallback)]);
      } else out.push(['true', col(fallback)]);
      return out;
    }
    ts.buildings.style = new C.Cesium3DTileStyle({ color: { conditions: conds('buildings', 'building_id', def.layer === 'buildings' ? NONE : CHALK) } });
    ts.streets.style = new C.Cesium3DTileStyle({ color: { conditions: conds('streets', 'segment_id', ROAD) } });
    var showPanels = state.layers.panels;
    var yp = state.path === 'trend' ? 'equip_year_trend' : 'equip_year';
    ts.solar.show = showPanels;
    ts.solar.style = new C.Cesium3DTileStyle({
      show: state.lens === 'transition' ? '${' + yp + '} <= ' + state.year : 'true',
      color: { conditions: [['${kind} === "collector"', col(COLLECTOR)], ['true', col(PVPANEL)]] }
    });
    ts.coast.show = state.layers.coast;
    ts.coast.style = new C.Cesium3DTileStyle({ color: { conditions: [
      [sel && sel.layer === 'coast' ? '${zone_id} === "' + sel.id + '"' : 'false', col(SUN, 0.55)],
      ['${coast_class} === "strip_100m"', col(COAST.strip_100m, 0.5)], ['true', col(COAST.marine_500m, 0.28)]] } });
    ts.sources.show = state.layers.sites;
    ts.sources.style = new C.Cesium3DTileStyle({ color: { conditions: [
      [sel && sel.layer === 'sources' ? '${site_id} === "' + sel.id + '"' : 'false', col(SUN, 0.8)],
      ['${kind} === "power_station"', col('#E4572E', 0.7)], ['true', col('#6B7785', 0.4)]] } });
    if (labels) labels.show = state.layers.labels;
    scene.requestRender();
  }

  // ------------------------------------------------------------------ basemap drawn from the vector data, tile by tile
  function Basemap(bm) {
    this.bm = bm;
    this.tilingScheme = new C.GeographicTilingScheme();
    var r = bm.region.bbox;
    this.rectangle = C.Rectangle.fromDegrees(r[0] - 2.5, r[1] - 2.5, r[2] + 2.5, r[3] + 2.5);
    this.tileWidth = 256; this.tileHeight = 256; this.minimumLevel = 0; this.maximumLevel = 18;
    this.errorEvent = new C.Event(); this.credit = undefined; this.tileDiscardPolicy = undefined; this.proxy = undefined;
    this.hasAlphaChannel = false; this.ready = true;
    // where the coast crosses the top and bottom of the mapped region (the land is continued straight beyond it)
    var top = 180, bottom = 180;
    bm.region.land.forEach(function (poly) { poly[0].forEach(function (p) {
      if (Math.abs(p[1] - r[3]) < 1e-6) top = Math.min(top, p[0]);
      if (Math.abs(p[1] - r[1]) < 1e-6) bottom = Math.min(bottom, p[0]);
    }); });
    this.edge = { top: top, bottom: bottom };
  }
  Basemap.prototype.getTileCredits = function () { return undefined; };
  Basemap.prototype.pickFeatures = function () { return undefined; };
  Basemap.prototype.requestImage = function (x, y, level) {
    var bm = this.bm, rect = this.tilingScheme.tileXYToRectangle(x, y, level), D = C.Math.DEGREES_PER_RADIAN;
    var W = rect.west * D, S = rect.south * D, E = rect.east * D, N = rect.north * D, size = 256;
    var cv = document.createElement('canvas'); cv.width = size; cv.height = size;
    var g = cv.getContext('2d'), sx = size / (E - W), sy = size / (N - S);
    function X(lon) { return (lon - W) * sx; }
    function Y(lat) { return (N - lat) * sy; }
    function ring(pts) { for (var i = 0; i < pts.length; i++) { if (i) g.lineTo(X(pts[i][0]), Y(pts[i][1])); else g.moveTo(X(pts[i][0]), Y(pts[i][1])); } g.closePath(); }
    function multi(polys) { g.beginPath(); polys.forEach(function (poly) { poly.forEach(ring); }); }
    function hits(b) { return !(b[0] > E || b[2] < W || b[1] > N || b[3] < S); }
    var mPx = sy / 111000;                                   // pixels per metre
    function sea() {
      var gr = g.createLinearGradient(X(-16.12), 0, X(-15.72), 0);
      gr.addColorStop(0, '#3F8C96'); gr.addColorStop(0.45, '#4C9AA0'); gr.addColorStop(1, '#6DB7B3');
      g.fillStyle = gr; g.fillRect(0, 0, size, size);
    }
    function land(polys) {
      multi(polys);
      g.lineJoin = 'round';
      g.strokeStyle = 'rgba(190, 228, 220, .32)'; g.lineWidth = Math.max(3, Math.min(60, 420 * mPx)); g.stroke();   // shallows
      g.strokeStyle = 'rgba(214, 238, 230, .42)'; g.lineWidth = Math.max(2, Math.min(34, 160 * mPx)); g.stroke();
      g.strokeStyle = 'rgba(255, 252, 240, .85)'; g.lineWidth = Math.max(1.2, Math.min(5, 14 * mPx)); g.stroke();    // surf line
      g.fillStyle = '#E7D8B8'; g.fill('evenodd');
    }
    sea();
    var rb = bm.region.bbox;
    land(bm.region.land);
    g.fillStyle = '#E7D8B8';
    if (E > rb[2]) g.fillRect(X(rb[2]) - 1, 0, size + 2, size);                                   // the mainland continues east
    if (N > rb[3]) g.fillRect(X(this.edge.top), Y(90), X(rb[2]) - X(this.edge.top) + 1, Y(rb[3]) - Y(90) + 1);
    if (S < rb[1]) g.fillRect(X(this.edge.bottom), Y(rb[1]) - 1, X(rb[2]) - X(this.edge.bottom) + 1, Y(-90) - Y(rb[1]) + 1);
    var cb = bm.city.bbox;
    if (level >= 10 && hits(cb)) {
      g.save();
      g.beginPath(); g.rect(X(cb[0]), Y(cb[3]), X(cb[2]) - X(cb[0]), Y(cb[1]) - Y(cb[3])); g.clip();
      sea(); land(bm.city.land);
      if (level >= 11) {
        var fill = { residential: '#EDE2C8', green: '#CBD6A6', industrial: '#DDD0B4', military: '#E2D3AE', civic: '#EAD9C3' };
        bm.landuse.forEach(function (u) { g.beginPath(); ring(u.r); g.fillStyle = fill[u.k] || '#E7D8B8'; g.fill(); });
        bm.piers.forEach(function (p) { g.beginPath(); ring(p); g.fillStyle = '#D9D1BF'; g.fill(); });
        bm.airport.forEach(function (a) {
          g.beginPath();
          if (a.t === 'poly') { ring(a.c); g.fillStyle = '#DAD3C3'; g.fill(); return; }
          a.c.forEach(function (p, i) { if (i) g.lineTo(X(p[0]), Y(p[1])); else g.moveTo(X(p[0]), Y(p[1])); });
          g.lineCap = 'butt'; g.strokeStyle = a.k === 'runway' ? '#CFC8B8' : '#D8D1C1';
          g.lineWidth = Math.max(1, (a.k === 'runway' ? 45 : 18) * mPx); g.stroke();
        });
      }
      g.restore();
    }
    return Promise.resolve(cv);
  };

  // ------------------------------------------------------------------ scene
  function sunDate() {
    var d = { jun: [5, 21], mar: [2, 21], dec: [11, 21] }[state.sun.day];
    var h = state.sun.hour - 1;                               // Morocco keeps UTC+1
    return C.JulianDate.fromDate(new Date(Date.UTC(2026, d[0], d[1], Math.floor(h), Math.round((h % 1) * 60))));
  }
  function applySun() {
    widget.clock.currentTime = sunDate();
    scene.shadowMap.enabled = state.sun.shadows;
    scene.requestRender();
  }
  function initScene() {
    widget = new C.CesiumWidget('scene', {
      baseLayer: false, terrainProvider: new C.EllipsoidTerrainProvider(), skyBox: false, scene3DOnly: true,
      requestRenderMode: true, maximumRenderTimeChange: Infinity, shadows: true, msaaSamples: 4, showRenderLoopErrors: false,
      contextOptions: { webgl: { powerPreference: 'high-performance' } }
    });
    scene = widget.scene;
    widget.clock.shouldAnimate = false;
    scene.globe.baseColor = C.Color.fromCssColorString('#4C9AA0');
    scene.globe.showGroundAtmosphere = false; scene.globe.enableLighting = false;
    scene.globe.shadows = C.ShadowMode.RECEIVE_ONLY; scene.globe.depthTestAgainstTerrain = false;
    scene.backgroundColor = C.Color.fromCssColorString('#BFE0E2');
    if (scene.sun) scene.sun.show = false;
    if (scene.moon) scene.moon.show = false;
    scene.fog.enabled = false; scene.highDynamicRange = false;
    scene.shadowMap.softShadows = true; scene.shadowMap.size = 4096; scene.shadowMap.darkness = 0.62; scene.shadowMap.maximumDistance = 9000;
    var ctl = scene.screenSpaceCameraController;
    ctl.minimumZoomDistance = 40; ctl.maximumZoomDistance = 42000;
    scene.imageryLayers.add(new C.ImageryLayer(new Basemap(basemap)));
    applySun();
    scene.frameState.creditDisplay.addStaticCredit(new C.Credit('<span>© OpenStreetMap contributors, Overture Maps, Microsoft ML Buildings, ERA5</span>', true));
    scene.renderError.addEventListener(function (s, e) { fail(e); });
  }
  var HOME = { heading: 34, pitch: -36 };
  // pixels of the window that panels cover on each side, so that views are centred on the part of the map that is free
  function covers() {
    var mid = innerWidth >= 780, wide = innerWidth >= 1100;
    var box = function (id) { var e = $(id); return e && e.offsetWidth ? e.getBoundingClientRect() : null; };
    var p = box('panel'), sd = box('side'), dk = box('deck'), br = box('bar');
    if (!mid) return { left: 0, right: 0, top: br ? br.bottom : 0, bottom: innerHeight - (state.sel && sd ? sd.top : (p ? p.top : innerHeight)) };   // phone: sheets rise from the bottom
    return { left: p ? p.right : 0, right: wide && sd ? innerWidth - sd.left : 0, top: br ? br.bottom : 0, bottom: dk ? innerHeight - dk.top : 0 };
  }
  // where to aim so that a point lands in the middle of the free part of the window
  function aimFor(lon, lat, range, heading, pitch) {
    var c = covers(), mpp = 1.155 * range / Math.max(innerWidth, innerHeight), h = C.Math.toRadians(heading);
    var dx = (c.left - c.right) / 2 * mpp, dy = (c.bottom - c.top) / 2 * mpp / Math.sin(C.Math.toRadians(Math.abs(pitch)));
    var east = -dx * Math.cos(h) - dy * Math.sin(h), north = dx * Math.sin(h) - dy * Math.cos(h);
    return [lon + east / (111320 * Math.cos(C.Math.toRadians(lat))), lat + north / 110540];
  }
  function homeView(duration) {
    var v = summary.area.view_lonlat, c = covers(), free = Math.max(320, innerWidth - c.left - c.right);
    var range = Math.max(4600, Math.min(9500, 3500 * innerWidth / free)), a = aimFor(v[0], v[1], range, HOME.heading, HOME.pitch);
    scene.camera.flyToBoundingSphere(new C.BoundingSphere(C.Cartesian3.fromDegrees(a[0], a[1], 0), 100), {
      offset: new C.HeadingPitchRange(C.Math.toRadians(HOME.heading), C.Math.toRadians(HOME.pitch), range), duration: duration == null ? 1.2 : duration
    });
    state.top = false; renderTools();
  }
  function flyTo(lon, lat, range) {
    var heading = C.Math.toDegrees(scene.camera.heading), a = aimFor(lon, lat, range, heading, -42);
    scene.camera.flyToBoundingSphere(new C.BoundingSphere(C.Cartesian3.fromDegrees(a[0], a[1], 0), 1), {
      offset: new C.HeadingPitchRange(C.Math.toRadians(heading), C.Math.toRadians(-42), range), duration: 1.1
    });
    state.top = false; renderTools();
  }
  function centreTarget() {
    var cv = scene.canvas, p = scene.camera.pickEllipsoid(new C.Cartesian2(cv.clientWidth / 2, cv.clientHeight / 2));
    return p || C.Cartesian3.fromDegrees(summary.area.view_lonlat[0], summary.area.view_lonlat[1], 0);
  }
  function toggleTop() {
    var target = centreTarget(), range = Math.max(600, C.Cartesian3.distance(scene.camera.positionWC, target));
    state.top = !state.top;
    scene.camera.flyToBoundingSphere(new C.BoundingSphere(target, 1), {
      offset: new C.HeadingPitchRange(state.top ? 0 : C.Math.toRadians(HOME.heading), C.Math.toRadians(state.top ? -89.5 : HOME.pitch), range), duration: 0.9
    });
    renderTools();
  }
  function zoom(f) {
    var target = centreTarget(), d = C.Cartesian3.distance(scene.camera.positionWC, target);
    if (f > 0) scene.camera.zoomIn(d * 0.4); else scene.camera.zoomOut(Math.min(d * 0.65, 42000 - d));
    scene.requestRender();
  }

  function loadTilesets() {
    var names = ['coast', 'streets', 'sources', 'buildings', 'solar'];
    return Promise.all(names.map(function (n) {
      return C.Cesium3DTileset.fromUrl('data/' + n + '/tileset.json', {
        // buildings cast on the ground and the streets but not on each other: self-shadowing speckles flat roofs
        shadows: n === 'buildings' ? C.ShadowMode.CAST_ONLY : (n === 'streets' ? C.ShadowMode.RECEIVE_ONLY : C.ShadowMode.DISABLED),
        maximumScreenSpaceError: 1, backFaceCulling: n !== 'solar'
      });
    })).then(function (list) {
      list.forEach(function (set, i) {
        ts[names[i]] = set;
        set.colorBlendMode = C.Cesium3DTileColorBlendMode.REPLACE;
        // Legend colours must read true on the map, so the tiles are not sent through the physically based
        // lighting and its tone curve: roofs keep the exact class colour, walls are shaded by their bearing to the sun.
        var solid = names[i] === 'buildings' || names[i] === 'solar';
        set.customShader = new C.CustomShader({
          lightingModel: C.LightingModel.UNLIT,
          fragmentShaderText: [
            'void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {',
            '  material.diffuse = czm_srgbToLinear(material.diffuse);',        // style colours arrive as sRGB
            solid ? [
              '  vec3 n = normalize(fsInput.attributes.normalEC);',
              '  if (!gl_FrontFacing) { n = -n; }',
              '  vec3 up = normalize(czm_viewRotation * normalize(fsInput.attributes.positionWC));',
              '  float top = smoothstep(0.35, 0.8, dot(n, up));',
              '  float lit = max(dot(n, czm_lightDirectionEC), 0.0);',
              '  material.diffuse *= mix(0.40 + 0.36 * lit, 1.0, top);'].join('\n') : '',
            '}'].join('\n')
        });
        scene.primitives.add(set);
      });
    });
  }
  function readTable(set) {
    return new Promise(function (resolve) {
      var tries = 0;
      (function attempt() {
        var content = set.root && set.root.content;
        if (content && content.featuresLength > 0) {
          var out = [], n = content.featuresLength, ids = content.getFeature(0).getPropertyIds();
          for (var i = 0; i < n; i++) {
            var f = content.getFeature(i), r = { _i: i };
            for (var k = 0; k < ids.length; k++) r[ids[k]] = f.getProperty(ids[k]);
            out.push(r);
          }
          resolve(out);
        } else if (tries++ > 600) resolve([]);
        else { scene.requestRender(); setTimeout(attempt, 100); }
      })();
    });
  }
  function addLabels() {
    labels = scene.primitives.add(new C.LabelCollection({ scene: scene }));
    var ink = C.Color.fromCssColorString(INK), halo = C.Color.fromCssColorString('#FBF6E9');
    var placed = [];
    basemap.labels.forEach(function (l) {
      var big = l.k === 'city', mid = l.k === 'district';
      // names closer than about 450 m to one already placed are dropped
      if (!big && placed.some(function (q) { return Math.abs(q[0] - l.p[0]) < 0.0045 && Math.abs(q[1] - l.p[1]) < 0.0028; })) return;
      if (!big) placed.push(l.p);
      labels.add({
        position: C.Cartesian3.fromDegrees(l.p[0], l.p[1], (l.h || 0) + (big ? 0 : 14)), text: l.n,
        font: (big ? '700 26px' : (mid ? '600 15px' : '500 14px')) + ' "Bricolage Grotesque", sans-serif',
        fillColor: ink, outlineColor: halo, outlineWidth: big ? 5 : 4, style: C.LabelStyle.FILL_AND_OUTLINE,
        horizontalOrigin: C.HorizontalOrigin.CENTER, verticalOrigin: C.VerticalOrigin.BOTTOM,
        distanceDisplayCondition: big ? new C.DistanceDisplayCondition(9000, 9e6) : new C.DistanceDisplayCondition(0, mid ? 9000 : 5200),
        disableDepthTestDistance: Number.POSITIVE_INFINITY
      });
    });
  }

  // ------------------------------------------------------------------ picking
  var ORDER = ['solar', 'buildings', 'sources', 'streets', 'coast'];
  function layerOf(f) { for (var k in ts) if (ts[k] === f.tileset) return k; return null; }
  function pickAt(pos) {
    var list = scene.drillPick(pos, 6), best = null, rank = 99;
    list.forEach(function (f) {
      if (!(f instanceof C.Cesium3DTileFeature)) return;
      var l = layerOf(f), r = ORDER.indexOf(l);
      if (r >= 0 && r < rank) { rank = r; best = { layer: l, feature: f }; }
    });
    return best;
  }
  function props(f) { var o = {}; f.getPropertyIds().forEach(function (k) { o[k] = f.getProperty(k); }); return o; }
  function select(hit) {
    if (!hit) { state.sel = null; }
    else if (hit.layer === 'solar' || hit.layer === 'buildings') {
      var row = hit.layer === 'solar' ? rows.buildings[hit.feature.getProperty('building_index')] : byId[hit.feature.getProperty('building_id')];
      if (!row) return;
      var feat = ts.buildings.root.content.getFeature(row._i);
      state.sel = { layer: 'buildings', id: row.building_id, row: row, feature: feat };
    } else {
      var p = props(hit.feature);
      state.sel = { layer: hit.layer, id: p.segment_id || p.zone_id || p.site_id, row: p, feature: hit.feature };
    }
    if (silhouette) silhouette.selected = state.sel && state.sel.feature ? [state.sel.feature] : [];
    $('hint').hidden = true;
    applyStyles(); renderSide();
  }
  function initPicking() {
    var h = new C.ScreenSpaceEventHandler(scene.canvas), last = 0;
    h.setInputAction(function (e) { select(pickAt(e.position)); }, C.ScreenSpaceEventType.LEFT_CLICK);
    h.setInputAction(function (e) {
      var now = Date.now(); if (now - last < 90) return; last = now;
      var f = scene.pick(e.endPosition);
      scene.canvas.style.cursor = f instanceof C.Cesium3DTileFeature ? 'pointer' : '';
    }, C.ScreenSpaceEventType.MOUSE_MOVE);
    if (C.PostProcessStageLibrary.isSilhouetteSupported(scene)) {
      silhouette = C.PostProcessStageLibrary.createEdgeDetectionStage();
      silhouette.uniforms.color = C.Color.fromCssColorString(INK); silhouette.uniforms.length = 0.012; silhouette.selected = [];
      scene.postProcessStages.add(C.PostProcessStageLibrary.createSilhouetteStage([silhouette]));
    }
  }

  // ------------------------------------------------------------------ interface: bar and search
  function renderBar() {
    document.documentElement.lang = state.lang;
    LENSES.forEach(function (k) { document.body.classList.toggle('lens-' + k, k === state.lens); });
    document.body.classList.toggle('no-deck', !state.deck);
    $('place').innerHTML = '<i></i><b>' + t.place + '</b>' + (summary ? '<span class="num">' + nf(summary.totals.buildings) + ' ' + t.ui.buildings + '</span>' : '');
    $('search-input').placeholder = t.ui.search; $('search-input').setAttribute('aria-label', t.ui.search);
    $('status').innerHTML = '<button type="button" class="cap" data-sun aria-pressed="' + !$('sun-pop').hidden + '" title="' + t.tools.sun + '">' + icon('sun') + '<span class="num">' + t.sun[state.sun.day] + ', ' + hourText(state.sun.hour) + '</span></button>' +
      (summary ? '<span class="cap quiet">' + icon('thermo') + '<span class="num">' + nf(summary.climate.t_mean_c) + ' °C</span><small>' + t.ui.mean + '</small></span>' : '');
    $('lang').innerHTML = ['en', 'fr'].map(function (k) { return '<button type="button" data-lang="' + k + '" aria-pressed="' + (k === state.lang) + '">' + k.toUpperCase() + '</button>'; }).join('');
    $('btn-about').innerHTML = icon('info'); $('btn-about').title = t.about; $('btn-about').setAttribute('aria-label', t.about);
    $('btn-tour').innerHTML = icon('tour'); $('btn-tour').title = t.tour; $('btn-tour').setAttribute('aria-label', t.tour);
  }
  function fold(s) { return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
  var searchIndex = null, searchHits = [], searchAt = 0;
  function buildSearch() {
    var out = [], streets = {};
    rows.buildings.forEach(function (r) { if (r.name) out.push({ k: 'b', n: r.name, row: r, key: fold(r.name) }); });
    rows.streets.forEach(function (r) { if (r.name) (streets[r.name] = streets[r.name] || []).push(r); });
    Object.keys(streets).forEach(function (n) { var l = streets[n]; out.push({ k: 's', n: n, row: l[Math.floor(l.length / 2)], key: fold(n) }); });
    basemap.labels.forEach(function (l) { out.push({ k: 'p', n: l.n, p: l.p, key: fold(l.n) }); });
    return out;
  }
  function renderSearch() {
    var q = fold($('search-input').value.trim()), box = $('search-list');
    searchIndex = searchIndex || buildSearch();
    searchHits = q.length < 2 ? [] : searchIndex.filter(function (h) { return h.key.indexOf(q) >= 0; })
      .sort(function (a, b) { return (a.key.indexOf(q) === 0 ? 0 : 1) - (b.key.indexOf(q) === 0 ? 0 : 1) || a.n.length - b.n.length; }).slice(0, 7);
    searchAt = Math.min(searchAt, Math.max(0, searchHits.length - 1));
    box.hidden = q.length < 2;
    $('search-input').setAttribute('aria-expanded', !box.hidden);
    box.innerHTML = searchHits.length ? searchHits.map(function (h, i) {
      var kind = h.k === 'b' ? t.cls.use[h.row.function_group] : (h.k === 's' ? t.card.street : t.ui.place);
      return '<button type="button" role="option" data-hit="' + i + '" aria-selected="' + (i === searchAt) + '"><span>' + esc(h.n) + '</span><small>' + kind + '</small></button>';
    }).join('') : '<p>' + t.ui.noResult + '</p>';
  }
  function closeSearch() { $('search-list').hidden = true; $('search-input').setAttribute('aria-expanded', 'false'); }
  function goHit(h) {
    if (!h) return;
    $('search-input').value = h.n; closeSearch(); $('search-input').blur();
    if (h.k === 'p') { flyTo(h.p[0], h.p[1], 1800); return; }
    selectRow(h.k === 'b' ? 'buildings' : 'streets', h.row);
    flyTo(h.row.lon, h.row.lat, h.k === 'b' ? 620 : 900);
  }
  function selectRow(layer, row) { select({ layer: layer, feature: ts[layer].root.content.getFeature(row._i) }); }
  function nearestBuilding(ll) {
    var best = null, d = Infinity;
    rows.buildings.forEach(function (r) { var q = (r.lon - ll[0]) * (r.lon - ll[0]) + (r.lat - ll[1]) * (r.lat - ll[1]); if (q < d) { d = q; best = r; } });
    return best;
  }

  // ------------------------------------------------------------------ interface: rail, colouring chips, legend
  function renderRail() {
    var lensIcon = { demand: 'flame', solar: 'roof', transition: 'trend', evidence: 'shield' }, layerIcon = { panels: 'grid', coast: 'wave', sites: 'plant', labels: 'tag' };
    $('rail').innerHTML = '<div class="rail-group" role="tablist" aria-label="' + t.ui.views + '">' + LENSES.map(function (k) {
      return '<button type="button" role="tab" data-lens="' + k + '" aria-selected="' + (k === state.lens) + '">' + icon(lensIcon[k]) + '<span>' + t.lens[k] + '</span></button>';
    }).join('') + '</div><div class="rail-group layers" role="group" aria-label="' + t.layers + '">' + Object.keys(layerIcon).map(function (k) {
      return '<button type="button" data-layer="' + k + '" aria-pressed="' + !!state.layers[k] + '" data-tip="' + t.layer[k][0] + '" aria-label="' + t.layer[k][0] + '">' + icon(layerIcon[k]) + '</button>';
    }).join('') + '</div>';
  }
  function renderModes() {
    var lens = state.lens, el = $('modes');
    el.hidden = MODES[lens].length < 2;
    el.setAttribute('aria-label', t.colourBy);
    el.innerHTML = MODES[lens].map(function (m) { return '<button type="button" data-mode="' + m + '" aria-pressed="' + (m === state.mode[lens]) + '">' + t.modes[m] + '</button>'; }).join('');
  }
  function answer() {
    var s = summary, T = s.totals, n = T.buildings, lens = state.lens;
    if (lens === 'demand' && state.mode.demand === 'streets') return t.a.streets({ streetKm: nf(T.street_km), candKm: nf(T.street_candidate_km, 1), thr: nf(s.breaks.line_density_mwh_m_a[1], 1) });
    if (lens === 'demand') return t.a.demand({ thermal: nf(T.thermal_gwh), dhwShare: nf(100 * T.dhw_gwh / T.thermal_gwh), coolShare: nf(100 * T.cooling_gwh / T.thermal_gwh), heatShare: nf(100 * T.heating_gwh / T.thermal_gwh), tmean: nf(s.climate.t_mean_c) });
    if (lens === 'solar') return t.a.solar({ fits: nf(s.counts.solar_fit.fits), n: nf(n), coll: nf(T.collector_m2), cover: nf(100 * T.dhw_cover), pv: nf(T.pv_mwp) });
    if (lens === 'transition') { var e = s.scenario.target[s.scenario.target.length - 1]; return t.a.transition({ roofs: nf(e.roofs), co2: nf(e.co2_avoided_t) }); }
    return t.a.evidence({ high: nf(100 * s.counts.confidence.high / n), assumed: nf(100 * s.counts.height_source.assumed / n) });
  }
  var SPLIT = ['#EE9142', '#4E9CC4', '#C8553D'];
  function months() {
    var m = summary.climate.monthly.gti_collector_kwh_m2, mx = Math.max.apply(null, m);
    return '<div class="mini"><p>' + t.mini.sun(nf(summary.climate.gti_collector_kwh_m2_a)) + '</p><div class="months">' + m.map(function (v) { return '<i style="height:' + Math.round(100 * v / mx) + '%" title="' + nf(v) + ' kWh/m²"></i>'; }).join('') +
      '</div><div class="months-key">' + t.mini.months.map(function (x) { return '<span>' + x + '</span>'; }).join('') + '</div></div>';
  }
  function segrow(label, frac, value, color) {
    return '<div class="segrow"><span>' + label + '</span><div class="seg-track"><i style="width:' + (100 * Math.max(0, Math.min(1, frac))).toFixed(1) + '%;background:' + color + '"></i></div><b class="num">' + value + '</b></div>';
  }
  function renderPanel() {
    var def = modeDef(), lens = state.lens, src = def.layer === 'streets' ? rows.streets : rows.buildings, total = src.length || 1;
    var active = Object.keys(state.filter).length > 0;
    var html = '<h1 class="q">' + t.q[lens] + '</h1><p class="answer only-small">' + answer() + '</p>';
    html += '<div class="legend' + (active ? ' filtered' : '') + '">' + def.classes.map(function (c) {
      var n = 0; for (var i = 0; i < src.length; i++) if (c.test(src[i])) n++;
      return '<button type="button" data-class="' + c.id + '" aria-pressed="' + !!state.filter[c.id] + '"><span class="sw"><i style="background:' + c.color + '"></i></span><span class="lb">' + c.label +
        '</span><span class="ct num">' + nf(n) + '</span><span class="bar"><b style="width:' + (100 * n / total).toFixed(1) + '%"></b></span></button>';
    }).join('') + '</div>';
    html += '<p class="legend-note">' + (active ? '<button type="button" class="clear" data-clear>' + t.clear + '</button>' : t.legendNote) + '</p>';
    html += '<div class="only-small"><p class="sub">' + t.layers + '</p><div class="toggles">' + ['panels', 'coast', 'sites', 'labels'].map(function (k) {
      return '<label class="toggle"><span>' + t.layer[k][0] + (t.layer[k][1] ? '<small>' + t.layer[k][1] + '</small>' : '') + '</span><input type="checkbox" data-layer="' + k + '"' + (state.layers[k] ? ' checked' : '') + '></label>';
    }).join('') + '</div></div>';
    $('panel-body').innerHTML = html;
    if (!$('panel').querySelector('.foot')) { var f = document.createElement('div'); f.className = 'foot'; $('panel').appendChild(f); }
    $('panel').querySelector('.foot').innerHTML = t.foot + ' <button type="button" data-about>' + t.footLink + '</button>';
    $('panel-handle').innerHTML = '<span>' + t.q[lens] + '</span>' + icon('chev');
    $('panel-handle').setAttribute('aria-label', t.panelOpen);
  }

  // ------------------------------------------------------------------ interface: side panel (city overview or the selected object)
  function gapList(s) {
    return String(s || '').split('; ').filter(Boolean).map(function (g) { return '<li>' + esc(state.lang === 'fr' && GAP_FR[g] ? GAP_FR[g] : g) + '</li>'; }).join('');
  }
  function table(list) {
    return '<table class="rows">' + list.filter(Boolean).map(function (r) { return '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td></tr>'; }).join('') + '</table>';
  }
  function section(title, body, open) { return '<details' + (open ? ' open' : '') + '><summary>' + title + icon('chev') + '</summary>' + body + '</details>'; }
  function kpi(value, unit, label) { return '<div class="kpi"><b>' + value + (unit ? '<small>' + unit + '</small>' : '') + '</b><span>' + label + '</span></div>'; }
  function pill(color, text) { return '<span class="pill"><i style="background:' + color + '"></i>' + text + '</span>'; }
  function sourceBlock(r) {
    return section(t.card.secSource, '<p class="src"><b>' + t.card.rows.source + '.</b> ' + esc(r.source) + '</p><p class="src"><b>' + t.card.rows.confidence + '.</b> ' + (r.building_id ? t.cls.conf[r.confidence] : t.cls.confShort[r.confidence]) +
      '</p><p class="src"><b>' + t.card.rows.gaps + '</b></p><ul class="gaps">' + gapList(r.data_gap) + '</ul>', true);
  }
  // a 240 degree dial: the arc is a share of a whole, the number in the middle is that share
  function gauge(frac, big, unit, label, color) {
    var f = Math.max(0, Math.min(1, frac || 0)), a0 = 150, sweep = 240, r = 58, cx = 80, cy = 72, ticks = '';
    function pt(deg, rad) { var a = deg * Math.PI / 180; return (cx + rad * Math.cos(a)).toFixed(1) + ' ' + (cy + rad * Math.sin(a)).toFixed(1); }
    function arc(to) { return 'M' + pt(a0, r) + ' A' + r + ' ' + r + ' 0 ' + (sweep * to > 180 ? 1 : 0) + ' 1 ' + pt(a0 + sweep * to, r); }
    for (var i = 0; i <= 24; i++) ticks += '<path d="M' + pt(a0 + sweep * i / 24, r + 9) + ' L' + pt(a0 + sweep * i / 24, r + (i % 6 === 0 ? 14 : 12)) + '"/>';
    return '<div class="gauge"><svg viewBox="0 0 160 112" aria-hidden="true"><g class="g-ticks">' + ticks + '</g><path class="g-track" d="' + arc(1) + '"/>' +
      (f > 0.004 ? '<path class="g-val" stroke="' + color + '" d="' + arc(f) + '"/>' : '') + '<circle class="g-knob" r="6.5" cx="' + pt(a0 + sweep * f, r).replace(' ', '" cy="') + '"/></svg>' +
      '<b class="g-num num">' + big + (unit ? '<small>' + unit + '</small>' : '') + '</b><p class="g-label">' + label + '</p></div>';
  }
  function overview() {
    var s = summary, T = s.totals, K = s.counts, n = T.buildings, lens = state.lens, o = t.over, g, kp, extra = '';
    if (lens === 'demand') {
      g = gauge(T.dhw_gwh / T.thermal_gwh, nf(100 * T.dhw_gwh / T.thermal_gwh), '%', o.gDemand(nf(T.thermal_gwh, 1)), SPLIT[0]);
      kp = kpi(nf(T.thermal_gwh, 1), t.unit.gwh, t.card.demand) + kpi(nf(T.population), '', o.pop) + kpi(nf(T.dhw_kwh_per_person), t.unit.kwh, o.perPerson) + kpi(nf(s.climate.t_mean_c), '°C', o.tmean);
      var mx = s.top_consumers[0].thermal_mwh_a;
      extra = '<p class="sub">' + t.mini.split + '</p>' + [[t.mini.dhw, T.dhw_gwh], [t.mini.cool, T.cooling_gwh], [t.mini.heat, T.heating_gwh]].map(function (p, i) { return segrow(p[0], p[1] / T.thermal_gwh, nf(p[1], 1) + ' ' + t.unit.gwh, SPLIT[i]); }).join('') +
        '<p class="sub">' + o.top + '</p><div class="toplist">' + s.top_consumers.slice(0, 6).map(function (c, i) {
          return '<button type="button" data-top="' + i + '"><span class="lb">' + esc(c.name) + '<small>' + t.cls.use[c.function_group] + '</small></span><b class="num">' + nf(c.thermal_mwh_a) + ' ' + t.unit.mwh + '</b><span class="bar"><b style="width:' + (100 * c.thermal_mwh_a / mx).toFixed(1) + '%"></b></span></button>';
        }).join('') + '</div>';
    } else if (lens === 'solar') {
      g = gauge(T.dhw_cover, nf(100 * T.dhw_cover), '%', o.gSolar, '#2A9D8F');
      kp = kpi(nf(T.collector_m2), t.unit.m2, o.collectors) + kpi(nf(T.solar_heat_gwh, 1), t.unit.gwh, o.solarHeat) + kpi(nf(T.pv_mwp, 1), t.unit.mwp, o.pv) + kpi(nf(T.pv_gwh, 1), t.unit.gwh, o.pvYield);
      extra = '<p class="sub">' + o.sunMonths + '</p>' + months();
    } else if (lens === 'transition') {
      var r = scenarioRow(), d = t.dock;
      g = gauge(r.roofs_share, nf(100 * r.roofs_share), '%', o.gTransition(nf(T.roofs_in_programme), state.year, d[state.path]), SUN);
      kp = kpi(nf(r.roofs), '', d.roofs) + kpi(nf(100 * r.dhw_cover), '%', d.sunWater) + kpi(nf(r.pv_mwp, 1), t.unit.mwp, d.pv) + kpi(nf(r.co2_avoided_t), t.unit.t, d.co2);
      extra = '<p class="note">' + d.sub + '.</p>';
    } else {
      g = gauge(K.confidence.high / n, nf(100 * K.confidence.high / n), '%', o.gEvidence, CONF.high);
      kp = kpi(nf(K.footprint_dataset.OpenStreetMap), '', o.osm) + kpi(nf(K.footprint_dataset['Microsoft ML Buildings']), '', o.ml) + kpi(nf(K.height_source.assumed), '', o.hAssumed) + kpi(nf(K.function_source.assumed), '', o.uAssumed);
      extra = '<p class="sub">' + o.missingTitle + '</p><ul class="gaps">' + o.missing.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul>';
    }
    return '<div class="side-head"><div class="kind">' + o.kind + '</div><h2>' + t.place + '</h2><div class="pills">' + pill(SUN, t.lens[lens]) + '</div></div>' +
      '<div class="side-body">' + g + '<p class="verdict">' + answer() + '</p><div class="kpis">' + kp + '</div>' + extra + '</div>';
  }
  function selection(s) {
    var c = t.card, R = c.rows, r = s.row, head, body;
    if (s.layer === 'buildings') {
      var assessed = r.solar_fit !== 'not_assessed', e = energy(r.thermal_kwh_a), v = c.verdict[r.solar_fit]({ collector: nf(r.collector_m2), cover: nf(100 * r.solar_cover) });
      var title = r.name ? esc(r.name) : c.unnamed + ' ' + String(r.building_id).slice(0, 8);
      head = '<div class="kind">' + t.cls.use[r.function_group] + '</div><h2>' + title + '</h2>' + (r.street ? '<div class="where">' + esc(r.street) + '</div>' : '') +
        '<div class="pills">' + pill(FIT[r.solar_fit], t.cls.fit[r.solar_fit]) + pill(CONF[r.confidence], t.cls.confShort[r.confidence]) + '</div>';
      var yr = function (y) { return y >= 9999 ? R.never : y; }, th = r.thermal_kwh_a;
      body = (r.collector_m2 > 0 ? gauge(r.solar_cover, nf(100 * r.solar_cover), '%', c.cover, FIT[r.solar_fit]) : '') + '<p class="verdict">' + v + '</p><div class="kpis">' +
        (assessed && th > 0 ? kpi(e[0], e[1], c.demand) : kpi('–', '', c.demand + ', ' + c.noDemand)) +
        (r.residents > 0 ? kpi(nf(r.residents), '', R.residents) : kpi(nf(r.floor_area_m2), t.unit.m2, R.floor)) +
        (r.collector_m2 > 0 ? kpi(nf(r.collector_m2), t.unit.m2, c.collector) : '') +
        (r.pv_kwp > 0 ? kpi(nf(r.pv_kwp, 1), t.unit.kwp, c.pv) : '') + '</div>' +
        (assessed && th > 0 ? [[R.dhw, r.dhw_kwh_a], [R.cool, r.cooling_kwh_a], [R.heat, r.heating_kwh_a]].map(function (p, i) { return segrow(p[0], p[1] / th, energyText(p[1]), SPLIT[i]); }).join('') : '') +
        '<div class="actions"><button type="button" class="btn sun" data-fly>' + icon('target') + c.fly + '</button></div>' +
        section(c.secDemand, table([
          [R.use, t.cls.use[r.function_group] + '<small>' + t.cls.usesrc[r.function_source] + '</small>'],
          [R.floor, nf(r.floor_area_m2) + ' ' + t.unit.m2], [R.storeys, nf(r.storeys) + (r.height_source === 'assumed' ? '<small>' + t.assumed + '</small>' : '')],
          [R.height, nf(r.height_m, 1) + ' ' + t.unit.m]
        ])) +
        section(c.secRoof, table([
          [R.slots, nf(r.roof_slots)], r.collector_need_m2 > 0 && [R.need, nf(r.collector_need_m2) + ' ' + t.unit.m2],
          r.collector_m2 > 0 && [R.placed, nf(r.collector_m2) + ' ' + t.unit.m2], r.solar_heat_kwh_a > 0 && [R.solarHeat, energyText(r.solar_heat_kwh_a)],
          r.pv_kwh_a > 0 && [R.pvYield, energyText(r.pv_kwh_a)], [R.shade, r.taller_neighbour ? c.yes : c.no],
          [R.coast, t.cls.coast[r.coast_class]], [R.dist, nf(r.coast_distance_m) + ' ' + t.unit.m]
        ])) +
        (r.equip_year < 9999 ? section(c.secPlan, table([
          [R.path, t.cls.path[r.supply_path === 'no_demand' || r.supply_path === 'not_assessed' ? 'pv_only' : r.supply_path]], [R.yearTarget, yr(r.equip_year)], [R.yearTrend, yr(r.equip_year_trend)]])) : '') +
        sourceBlock(r);
    } else if (s.layer === 'streets') {
      var thr = summary.breaks.line_density_mwh_m_a[1];
      head = '<div class="kind">' + (t.cls.road[r.road_class] || c.street) + '</div><h2>' + (r.name ? esc(r.name) : c.unnamedStreet) + '</h2><div class="pills">' + pill(DENS[r.density_class], t.cls.dens[r.density_class]) + '</div>';
      body = gauge(r.line_density_mwh_m_a / thr, nf(r.line_density_mwh_m_a, 2), '', c.gStreet(nf(thr, 1)), DENS[r.density_class]) + '<p class="verdict">' + c.verdict.street[r.density_class] + '</p><div class="kpis">' +
        kpi(nf(r.thermal_mwh_a), t.unit.mwh, R.thermal) + kpi(nf(r.buildings), '', R.buildings) + '</div>' +
        '<div class="actions"><button type="button" class="btn sun" data-fly>' + icon('target') + c.fly + '</button></div>' + table([[R.length, nf(r.length_m) + ' ' + t.unit.m]]) + sourceBlock(r);
    } else if (s.layer === 'coast') {
      head = '<div class="kind">' + c.zone + '</div><h2>' + t.cls.coast[r.coast_class] + '</h2>';
      body = '<p class="verdict">' + c.verdict.zone[r.coast_class] + '</p><div class="kpis">' + kpi(nf(r.area_ha), t.unit.ha, R.area) + kpi(nf(r.buildings), '', R.buildings.replace(/ .*/, '')) + '</div>' +
        (r.legal_ref ? table([[R.legal, esc(r.legal_ref)]]) : '') + sourceBlock(r);
    } else {
      head = '<div class="kind">' + c.site + '</div><h2>' + (r.name ? esc(r.name) : t.cls.site[r.kind]) + '</h2>';
      body = '<p class="verdict">' + c.verdict.site[r.kind] + '</p>' + table([[R.kind, t.cls.site[r.kind]], [R.area, nf(r.area_ha, 1) + ' ' + t.unit.ha],
        [R.siteHeat, r.heat_mwh_a > 0 ? nf(r.heat_mwh_a) + ' ' + t.unit.mwh : R.notReported]]) + sourceBlock(r);
    }
    return '<div class="side-head">' + head + '<button type="button" class="icon-btn" data-close aria-label="' + t.close + '" title="' + t.close + '">' + icon('close') + '</button></div><div class="side-body">' + body + '</div>';
  }
  function renderSide() {
    var s = state.sel, el = $('side'), body = el.querySelector('.side-body'), keep = body && el.dataset.key === (s ? s.id : 'over-' + state.lens) ? body.scrollTop : 0;
    document.body.classList.toggle('has-sel', !!s);
    el.dataset.key = s ? s.id : 'over-' + state.lens;
    el.innerHTML = s ? selection(s) : overview();
    if (keep) el.querySelector('.side-body').scrollTop = keep;
  }

  // ------------------------------------------------------------------ interface: chart row
  function scenarioRow() { var list = summary.scenario[state.path]; return list[state.year - 2025]; }
  var deckLang = null, lorenz = null;
  // buildings sorted from the largest demand down: how much of the city's demand the first share of them holds
  function concentration() {
    if (lorenz) return lorenz;
    var v = rows.buildings.map(function (r) { return r.thermal_kwh_a > 0 ? r.thermal_kwh_a : 0; }).sort(function (a, b) { return b - a; });
    var n = v.length, total = v.reduce(function (a, b) { return a + b; }, 0) || 1, acc = 0, pts = [[0, 0]], top10 = 0, step = Math.ceil(n / 80);
    for (var i = 0; i < n; i++) {
      acc += v[i];
      if ((i + 1) % step === 0 || i === n - 1) pts.push([(i + 1) / n, acc / total]);
      if (i + 1 === Math.round(n / 10)) top10 = acc / total;
    }
    return (lorenz = { pts: pts, top10: top10 });
  }
  function rose() {
    var m = summary.climate.monthly, g = m.gti_collector_kwh_m2, cd = m.cdd, gmax = Math.max.apply(null, g), cmax = Math.max.apply(null, cd), cx = 75, cy = 75, ri = 15, out = '';
    var names = []; for (var k = 0; k < 12; k++) names.push(new Intl.DateTimeFormat(state.lang === 'fr' ? 'fr-FR' : 'en-GB', { month: 'long' }).format(new Date(2026, k, 15)));
    function pt(deg, rad) { var a = (deg - 90) * Math.PI / 180; return (cx + rad * Math.cos(a)).toFixed(1) + ' ' + (cy + rad * Math.sin(a)).toFixed(1); }
    for (var i = 0; i < 12; i++) {
      var a1 = i * 30 + 2, a2 = i * 30 + 28, ro = ri + 43 * g[i] / gmax, c = HEAT[Math.min(4, Math.floor(5 * cd[i] / cmax))];
      out += '<path fill="' + c + '" d="M' + pt(a1, ri) + ' L' + pt(a1, ro) + ' A' + ro.toFixed(1) + ' ' + ro.toFixed(1) + ' 0 0 1 ' + pt(a2, ro) + ' L' + pt(a2, ri) + ' A' + ri + ' ' + ri + ' 0 0 0 ' + pt(a1, ri) + 'Z"><title>' +
        names[i] + ': ' + nf(g[i]) + ' kWh/m², ' + nf(cd[i]) + ' ' + t.deck.cdd + '</title></path>';
      out += '<text x="' + pt(i * 30 + 15, 68).replace(' ', '" y="') + '">' + t.mini.months[i] + '</text>';
    }
    return '<svg class="rose" viewBox="0 0 150 150" role="img" aria-label="' + t.deck.roseAlt + '"><circle cx="75" cy="75" r="58" class="rose-ring"/>' + out + '</svg>';
  }
  function renderDeck() {
    var s = summary, T = s.totals, K = s.counts, d = t.dock, k = t.deck, lc = concentration();
    var area = lc.pts.map(function (p) { return (200 * p[0]).toFixed(1) + ',' + (58 - 54 * p[1]).toFixed(1); }).join(' ');
    var cardA = '<article class="dcard dc-demand"><header><h3>' + k.aTitle + '</h3></header>' +
      '<div class="big"><b class="num">' + nf(T.thermal_gwh, 1) + '</b><span>' + t.unit.gwh + ' ' + t.unit.year + '</span></div>' +
      '<div class="area"><svg viewBox="0 0 200 60" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,58 ' + area + ' 200,58" fill="url(#ga)"/><polyline points="' + area + '" fill="none" stroke="#F5C56B" stroke-width="2" vector-effect="non-scaling-stroke"/>' +
      '<line x1="20" x2="20" y1="2" y2="58" stroke="#F3EFE4" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>' +
      '<defs><linearGradient id="ga" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#EE9142" stop-opacity=".55"/><stop offset="1" stop-color="#EE9142" stop-opacity=".04"/></linearGradient></defs></svg>' +
      '<i class="dot" style="left:10%;top:' + (100 * (58 - 54 * lc.top10) / 60).toFixed(1) + '%"></i><p class="area-note num">' + k.aTop(nf(100 * lc.top10)) + '</p></div>' +
      '<div class="axis"><span>0 %</span><span>' + k.aAxis + '</span><span>100 %</span></div></article>';
    var cardB = '<article class="dcard dc-sun"><header><h3>' + k.bTitle + '</h3></header><div class="dc-sun-row"><div class="dc-sun-text"><div class="big"><b class="num">' + nf(s.climate.gti_collector_kwh_m2_a) + '</b><span>' + k.bUnit + '</span></div>' +
      '<p class="key"><i style="background:' + HEAT[1] + '"></i>' + k.bKey1 + '</p><p class="key"><i style="background:linear-gradient(90deg,' + HEAT[0] + ',' + HEAT[4] + ')"></i>' + k.bKey2 + '</p></div>' + rose() + '</div></article>';
    var max = s.scenario.target[20].solar_heat_gwh, other = state.path === 'target' ? 'trend' : 'target';
    function pts(path) { return s.scenario[path].map(function (r, i) { return (i * 10).toFixed(0) + ',' + (40 - 36 * r.solar_heat_gwh / max).toFixed(1); }).join(' '); }
    var cardC = '<article class="dcard dc-time"><header><h3>' + d.title + '<small>' + d.sub + '</small></h3><div class="seg" role="group">' +
      ['target', 'trend'].map(function (p) { return '<button type="button" data-path="' + p + '" aria-pressed="' + (p === state.path) + '">' + d[p] + '</button>'; }).join('') +
      '</div><div class="year num" id="dock-year"></div></header>' +
      '<div class="track"><button type="button" class="play" id="dock-play"></button><div class="curve"><svg viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true">' +
      '<polygon points="0,40 ' + pts(state.path) + ' 200,40" fill="rgba(255,194,51,.22)"/><polyline points="' + pts(other) + '" fill="none" stroke="#A9C4C3" stroke-width="1.2" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>' +
      '<polyline points="' + pts(state.path) + '" fill="none" stroke="#FFC233" stroke-width="2" vector-effect="non-scaling-stroke"/><line id="dock-mark" y1="0" y2="40" stroke="#F3EFE4" stroke-width="1" vector-effect="non-scaling-stroke"/></svg>' +
      '<input type="range" id="dock-range" min="2025" max="2045" step="1" value="' + state.year + '" aria-label="' + d.title + '"></div></div>' +
      '<div class="ticks"><span>2025</span><span>2030</span><span>2035</span><span>2040</span><span>2045</span></div><div class="tstats" id="dock-kpis"></div></article>';
    var gaps = [['height', K.height_source.assumed, 'evidence', 'height', 'assumed'], ['ml', K.footprint_dataset['Microsoft ML Buildings'], 'evidence', 'footprint', 'ml'],
      ['use', K.function_source.assumed, 'evidence', 'usesrc', 'assumed'], ['none', K.solar_fit.not_assessed, 'solar', 'fit', 'not_assessed']];
    var cardD = '<article class="dcard dc-gaps"><header><h3>' + k.dTitle + '</h3><span class="count num">' + gaps.length + '</span></header><div class="gaprows">' + gaps.map(function (g) {
      return '<button type="button" data-gap="' + g.slice(2).join(',') + '">' + icon('alert') + '<span>' + k.dRows[g[0]] + '<small>' + k.dShare(nf(100 * g[1] / T.buildings)) + '</small></span><b class="num">' + nf(g[1]) + '</b></button>';
    }).join('') + '</div></article>';
    $('deck').innerHTML = cardA + cardB + cardC + cardD;
    deckLang = state.lang;
    updateDock();
  }
  function updateDock() {
    if (!$('dock-year')) return;
    var r = scenarioRow(), d = t.dock;
    $('dock-year').textContent = state.year;
    $('dock-range').value = state.year;
    $('dock-mark').setAttribute('x1', (state.year - 2025) * 10); $('dock-mark').setAttribute('x2', (state.year - 2025) * 10);
    $('dock-play').innerHTML = icon(state.playing ? 'pause' : 'play'); $('dock-play').setAttribute('aria-label', state.playing ? d.pause : d.play);
    $('dock-kpis').innerHTML = [[nf(r.roofs), d.roofs], [nf(100 * r.dhw_cover) + ' %', d.sunWater], [nf(r.pv_mwp, 1) + ' ' + t.unit.mwp, d.pv], [nf(r.co2_avoided_t) + ' ' + t.unit.t, d.co2]]
      .map(function (x) { return '<div><b class="num">' + x[0] + '</b><span>' + x[1] + '</span></div>'; }).join('');
  }
  function setYear(y) {
    state.year = y; updateDock(); applyStyles(); renderLegendCounts(); syncUrl();
    if (!state.sel && state.lens === 'transition') renderSide();
  }
  function renderLegendCounts() {
    if (state.lens !== 'transition') return;
    var def = modeDef(), total = rows.buildings.length || 1, btns = $('panel-body').querySelectorAll('.legend button');
    def.classes.forEach(function (c, i) {
      var n = 0; for (var k = 0; k < rows.buildings.length; k++) if (c.test(rows.buildings[k])) n++;
      if (btns[i]) { btns[i].querySelector('.ct').textContent = nf(n); btns[i].querySelector('.bar b').style.width = (100 * n / total).toFixed(1) + '%'; }
    });
  }
  function play(on) {
    state.playing = on; clearInterval(playTimer);
    if (on) {
      if (state.year >= 2045) setYear(2025);
      playTimer = setInterval(function () { if (state.year >= 2045) play(false); else setYear(state.year + 1); }, 520);
    }
    updateDock();
  }

  // ------------------------------------------------------------------ interface: tools, sun
  function renderTools() {
    var tl = t.tools, list = [['home', 'home', tl.home], ['top', state.top ? 'tilt' : 'top', state.top ? tl.tilt : tl.top], ['zin', 'plus', tl.zin], ['zout', 'minus', tl.zout], ['sun', 'sun', tl.sun],
      ['deck', 'chart', state.deck ? tl.deckHide : tl.deckShow]];
    if (document.fullscreenEnabled) list.push(['full', 'full', tl.full]);
    $('tools').innerHTML = list.map(function (b) {
      var pressed = b[0] === 'sun' ? !$('sun-pop').hidden : (b[0] === 'deck' ? state.deck : null);
      return '<button type="button" class="icon-btn" data-tool="' + b[0] + '" title="' + b[2] + '" aria-label="' + b[2] + '"' + (pressed == null ? '' : ' aria-pressed="' + pressed + '"') + '>' + icon(b[1]) + '</button>';
    }).join('');
  }
  function hourText(h) { var m = Math.round((h % 1) * 60); return Math.floor(h) + ':' + (m < 10 ? '0' : '') + m; }
  function renderSun() {
    var s = t.sun;
    $('sun-pop').innerHTML = '<h3>' + s.title + '</h3><label class="toggle" style="margin:0 -6px"><span>' + s.shadows + '</span><input type="checkbox" id="sun-shadows"' + (state.sun.shadows ? ' checked' : '') + '></label>' +
      '<div class="row"><span>' + s.day + '</span></div><div class="chips" style="margin-top:6px">' + ['jun', 'mar', 'dec'].map(function (k) { return '<button type="button" data-day="' + k + '" aria-pressed="' + (k === state.sun.day) + '">' + s[k] + '</button>'; }).join('') +
      '</div><div class="row"><span>' + s.hour + '</span><b class="num" id="sun-hour">' + hourText(state.sun.hour) + '</b></div><input type="range" id="sun-range" min="7" max="19" step="0.25" value="' + state.sun.hour + '" aria-label="' + s.hour + '"><p>' + s.note + '</p>';
  }
  function toggleSun() { $('sun-pop').hidden = !$('sun-pop').hidden; renderTools(); renderBar(); }

  // ------------------------------------------------------------------ interface: tour and method
  var tourStep = 0;
  function renderTour() {
    var steps = t.tourSteps, n = steps.length, tab = $('rail').querySelector('[data-lens="' + LENSES[tourStep] + '"]'), box = $('tour');
    box.innerHTML = '<div class="tour-box" role="dialog" aria-modal="true"><div class="step">' + t.step(tourStep + 1, n) + '</div><h3>' + steps[tourStep][0] + '</h3><p>' + steps[tourStep][1] +
      '</p><div class="tour-actions"><button type="button" class="btn quiet" data-skip>' + (tourStep < n - 1 ? t.skip : '') + '</button><button type="button" class="btn" data-next>' + (tourStep < n - 1 ? t.next : t.done) + '</button></div></div>';
    box.hidden = false;
    var bx = box.firstChild, r = tab.getBoundingClientRect();
    if (innerWidth >= 780) {                                   // the views sit in the rail on the left: the box points at them from the right
      var top = Math.max(8, Math.min(innerHeight - bx.offsetHeight - 8, r.top - 14));
      bx.classList.add('from-left'); bx.style.left = (r.right + 18) + 'px'; bx.style.top = top + 'px';
      bx.style.setProperty('--arrow', (r.top + r.height / 2 - top) + 'px');
    } else {
      var b = bx.getBoundingClientRect();
      bx.style.setProperty('--arrow', Math.max(18, Math.min(b.width - 18, r.left + r.width / 2 - b.left)) + 'px');
    }
    box.querySelector('[data-next]').focus();
  }
  function startTour() { tourStep = 0; setLens('demand'); renderTour(); }
  function endTour() { $('tour').hidden = true; store('heattwin-dakhla-tour', '1'); setLens('demand'); }

  function renderAbout() {
    var s = summary, P = s.params, T = s.totals, fr = state.lang === 'fr';
    var body = fr ? [
      '<h3>Ce que c’est</h3><p>Un jumeau thermique 3D de Dakhla : ' + nf(T.buildings) + ' bâtiments, chacun avec son besoin modélisé d’eau chaude, de climatisation et de chauffage, les capteurs et le photovoltaïque que son toit peut porter, et la source de chaque chiffre. Les bâtiments, toits, rues, bandes littorales et sites sont publiés en OGC 3D Tiles 1.1 ; cette page ne lit que ces tuiles.</p>',
      '<h3>D’après HeatTwin3D</h3><p>Le projet reprend le <a href="https://github.com/reza-geospatial/heattwin3d" target="_blank" rel="noopener">HeatTwin3D de reza-geospatial</a> (Apache-2.0) : sa bibliothèque écrit les tuiles, et son principe est conservé, chaque objet portant <b>source</b>, <b>confiance</b> et <b>lacunes</b>. L’original répond à la planification de la chaleur en Allemagne (réseaux, sondes géothermiques). À Dakhla, le climat pose une autre question : l’eau chaude domine, la climatisation reste modeste et le soleil est abondant. Les sondes, la vue du sous-sol et les enveloppes de plan d’urbanisme n’ont donc pas été repris.</p>',
      '<h3>Comment les chiffres sont établis</h3><ul>' +
      '<li><b>Bâtiments.</b> Emprises Overture Maps (OpenStreetMap et Microsoft ML Buildings). Sans nombre d’étages cartographié : ' + P.buildings.default_storeys + ' étages de ' + nf(P.buildings.storey_height_m) + ' m, par hypothèse.</li>' +
      '<li><b>Habitants.</b> ' + nf(P.population.value) + ' habitants (HCP, RGPH 2024, chiffre non revérifié ici) répartis selon la surface de plancher des logements, soit ' + nf(T.m2_floor_per_person, 1) + ' m² par personne.</li>' +
      '<li><b>Eau chaude.</b> ' + nf(P.hot_water.litres_per_person_day) + ' litres par personne et par jour à ' + nf(P.hot_water.delivery_temperature_c) + ' °C, par hypothèse.</li>' +
      '<li><b>Climatisation et chauffage.</b> Degrés-jours ERA5 2015 à 2024 (' + nf(s.climate.cdd) + ' de froid en base ' + nf(s.climate.cooling_base_c) + ' °C, ' + nf(s.climate.hdd) + ' de chaud en base ' + nf(s.climate.heating_base_c) + ' °C) multipliés par un coefficient de déperdition et une part de surface conditionnée supposés.</li>' +
      '<li><b>Toits.</b> Toits plats supposés, retrait de ' + nf(P.solar_roof.edge_setback_m) + ' m, la moitié des emplacements laissée libre. Capteurs : ' + nf(T.collector_yield_kwh_m2) + ' kWh par m² et par an. Photovoltaïque : ' + nf(T.pv_yield_kwh_kwp) + ' kWh par kWc. Pas de modèle d’ombrage.</li>' +
      '<li><b>Rues.</b> Le besoin des bâtiments à moins de ' + nf(P.streets.connect_max_distance_m) + ' m, divisé par la longueur de la rue. Le seuil de ' + nf(P.streets.candidate_mwh_m_a, 1) + ' MWh par mètre est celui du projet d’origine.</li>' +
      '<li><b>Transition.</b> Les toits sont équipés par mailles de ' + nf(P.transition.grid_cell_m) + ' m, dans l’ordre du rendement solaire. Deux rythmes d’illustration ; aucun programme officiel.</li>' +
      '<li><b>CO₂.</b> ' + nf(100 * P.baseline.dhw_butane_share) + ' % de l’eau chaude au butane, le reste à l’électricité, par hypothèse.</li></ul>',
      '<h3>Ce qui manque</h3><ul><li>Aucune consommation mesurée : tout besoin est une valeur de modèle.</li><li>Les hauteurs de ' + nf(100 * s.counts.height_source.assumed / T.buildings) + ' % des bâtiments sont supposées.</li><li>Les emprises détectées sur imagerie regroupent parfois un îlot entier.</li><li>Industrie, pêche, entrepôts frigorifiques et sites militaires ne sont pas évalués.</li><li>Le relief n’est pas représenté : la ville est posée sur un sol plat.</li></ul>',
      '<h3>Données et licences</h3><ul><li>Overture Maps ' + P.area.overture_release + ' : © contributeurs OpenStreetMap (ODbL), Microsoft ML Buildings (ODbL).</li><li>Climat : réanalyse ERA5 (ECMWF, Copernicus) via l’API historique d’Open-Meteo.</li><li>Visionneuse : CesiumJS (Apache-2.0). Police : Bricolage Grotesque (OFL).</li></ul>'
    ] : [
      '<h3>What this is</h3><p>A 3D thermal twin of Dakhla: ' + nf(T.buildings) + ' buildings, each with its modelled demand for hot water, cooling and heating, the collectors and solar power its roof can carry, and the source of every figure. Buildings, roof panels, streets, coastal bands and sites are published as OGC 3D Tiles 1.1, and this page reads nothing but those tiles.</p>',
      '<h3>Built on HeatTwin3D</h3><p>This follows <a href="https://github.com/reza-geospatial/heattwin3d" target="_blank" rel="noopener">HeatTwin3D by reza-geospatial</a> (Apache-2.0). Its library writes the tiles, and its principle is kept: every feature carries <b>source</b>, <b>confidence</b> and <b>data gaps</b>. The original serves municipal heat planning in Germany, with heat networks and borehole fields. Dakhla’s climate asks a different question: hot water dominates, cooling is modest and the sun is abundant. Boreholes, the underground view and development-plan envelopes were therefore left out.</p>',
      '<h3>How the numbers are made</h3><ul>' +
      '<li><b>Buildings.</b> Footprints from Overture Maps (OpenStreetMap and Microsoft ML Buildings). Where no storey count is mapped: ' + P.buildings.default_storeys + ' storeys of ' + nf(P.buildings.storey_height_m) + ' m, by assumption.</li>' +
      '<li><b>Residents.</b> ' + nf(P.population.value) + ' people (HCP, 2024 census, figure not re-checked here) spread over the floor area of housing, which gives ' + nf(T.m2_floor_per_person, 1) + ' m² a person.</li>' +
      '<li><b>Hot water.</b> ' + nf(P.hot_water.litres_per_person_day) + ' litres a person a day at ' + nf(P.hot_water.delivery_temperature_c) + ' °C, by assumption.</li>' +
      '<li><b>Cooling and heating.</b> ERA5 degree days for 2015 to 2024 (' + nf(s.climate.cdd) + ' cooling at base ' + nf(s.climate.cooling_base_c) + ' °C, ' + nf(s.climate.hdd) + ' heating at base ' + nf(s.climate.heating_base_c) + ' °C) times an assumed loss coefficient and conditioned share of the floor area.</li>' +
      '<li><b>Roofs.</b> Flat roofs assumed, ' + nf(P.solar_roof.edge_setback_m) + ' m setback, half of the slots left free. Collectors yield ' + nf(T.collector_yield_kwh_m2) + ' kWh per m² a year, solar power ' + nf(T.pv_yield_kwh_kwp) + ' kWh per kWp. No shading model.</li>' +
      '<li><b>Streets.</b> Demand of the buildings within ' + nf(P.streets.connect_max_distance_m) + ' m, divided by the street length. The ' + nf(P.streets.candidate_mwh_m_a, 1) + ' MWh per metre threshold is the one the original project uses.</li>' +
      '<li><b>Transition.</b> Roofs are equipped in ' + nf(P.transition.grid_cell_m) + ' m cells in order of solar yield. Two illustrative speeds, not an official programme.</li>' +
      '<li><b>CO₂.</b> ' + nf(100 * P.baseline.dhw_butane_share) + ' % of hot water from butane and the rest from electricity, by assumption.</li></ul>',
      '<h3>What is missing</h3><ul><li>No metered consumption: every demand figure is a model value.</li><li>Heights are assumed for ' + nf(100 * s.counts.height_source.assumed / T.buildings) + ' % of buildings.</li><li>Footprints detected from imagery sometimes merge a whole block.</li><li>Industry, fishing, cold stores and military sites are not assessed.</li><li>Terrain is not shown: the city stands on flat ground.</li></ul>',
      '<h3>Data and licences</h3><ul><li>Overture Maps ' + P.area.overture_release + ': © OpenStreetMap contributors (ODbL), Microsoft ML Buildings (ODbL).</li><li>Climate: ERA5 reanalysis (ECMWF, Copernicus) through the Open-Meteo historical weather API.</li><li>Viewer: CesiumJS (Apache-2.0). Typeface: Bricolage Grotesque (OFL).</li></ul>'
    ];
    $('modal').innerHTML = '<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><h2 id="modal-title">' + t.about + '</h2><button type="button" class="icon-btn" data-close aria-label="' + t.close + '">' + icon('close') + '</button></div><div class="modal-body">' + body.join('') + '</div></div>';
    $('modal').hidden = false;
    $('modal').querySelector('[data-close]').focus();
  }

  // ------------------------------------------------------------------ transitions between states
  function renderAll() {
    t = L[state.lang];
    renderBar(); renderRail(); renderModes(); renderPanel(); renderSide();
    if (deckLang !== state.lang) renderDeck(); else updateDock();
    renderTools(); renderSun();
    $('hint').textContent = t.hint;
    applyStyles(); syncUrl();
  }
  function setLens(lens) {
    if (state.lens !== lens) { state.filter = {}; play(false); }
    state.lens = lens;
    state.layers.panels = lens === 'solar' || lens === 'transition';
    state.layers.coast = lens === 'solar' && state.mode.solar === 'coast';
    renderAll();
  }
  function setMode(mode) {
    state.mode[state.lens] = mode; state.filter = {};
    if (state.lens === 'solar') state.layers.coast = mode === 'coast';
    renderAll();
  }
  function setLayer(k, on) { state.layers[k] = on; renderRail(); renderPanel(); applyStyles(); }

  function wire() {
    $('rail').addEventListener('click', function (e) {
      var b;
      if ((b = e.target.closest('[data-lens]'))) setLens(b.dataset.lens);
      else if ((b = e.target.closest('[data-layer]'))) setLayer(b.dataset.layer, !state.layers[b.dataset.layer]);
    });
    $('modes').addEventListener('click', function (e) { var b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); });
    $('lang').addEventListener('click', function (e) { var b = e.target.closest('[data-lang]'); if (b) { state.lang = b.dataset.lang; renderAll(); } });
    $('status').addEventListener('click', function (e) { if (e.target.closest('[data-sun]')) toggleSun(); });
    $('btn-about').addEventListener('click', renderAbout);
    $('btn-tour').addEventListener('click', startTour);

    var input = $('search-input');
    input.addEventListener('input', function () { searchAt = 0; renderSearch(); });
    input.addEventListener('focus', function () { if (input.value.trim().length >= 2) renderSearch(); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (searchHits.length) { searchAt = (searchAt + (e.key === 'ArrowDown' ? 1 : searchHits.length - 1)) % searchHits.length; renderSearch(); } }
      else if (e.key === 'Enter') goHit(searchHits[searchAt]);
      else if (e.key === 'Escape') { e.stopPropagation(); if ($('search-list').hidden) input.blur(); else closeSearch(); }
    });
    $('search-list').addEventListener('click', function (e) { var b = e.target.closest('[data-hit]'); if (b) goHit(searchHits[+b.dataset.hit]); });
    document.addEventListener('pointerdown', function (e) { if (!e.target.closest('#search')) closeSearch(); });

    $('panel').addEventListener('click', function (e) {
      var b;
      if ((b = e.target.closest('[data-class]'))) { var id = b.dataset.class; if (state.filter[id]) delete state.filter[id]; else state.filter[id] = true; renderPanel(); applyStyles(); }
      else if (e.target.closest('[data-clear]')) { state.filter = {}; renderPanel(); applyStyles(); }
      else if (e.target.closest('[data-about]')) renderAbout();
      else if (e.target.closest('#panel-handle')) { var open = $('panel').classList.toggle('open'); $('panel-handle').setAttribute('aria-expanded', open); }
    });
    $('panel').addEventListener('change', function (e) { var k = e.target.dataset.layer; if (k) { state.layers[k] = e.target.checked; renderRail(); applyStyles(); } });
    $('side').addEventListener('click', function (e) {
      var b;
      if (e.target.closest('[data-close]')) select(null);
      else if (e.target.closest('[data-fly]') && state.sel) flyTo(state.sel.row.lon, state.sel.row.lat, state.sel.layer === 'streets' ? 900 : 620);
      else if ((b = e.target.closest('[data-top]'))) { var c = summary.top_consumers[+b.dataset.top]; selectRow('buildings', nearestBuilding(c.lonlat)); flyTo(c.lonlat[0], c.lonlat[1], 700); }
    });
    $('deck').addEventListener('click', function (e) {
      var b;
      if ((b = e.target.closest('[data-path]'))) { state.path = b.dataset.path; if (state.lens !== 'transition') setLens('transition'); renderDeck(); renderSide(); applyStyles(); renderLegendCounts(); syncUrl(); }
      else if (e.target.closest('#dock-play')) { var on = !state.playing; if (state.lens !== 'transition') setLens('transition'); play(on); }
      else if ((b = e.target.closest('[data-gap]'))) {                 // open the matching evidence view with that class isolated
        var g = b.dataset.gap.split(',');
        state.lens = g[0]; state.mode[g[0]] = g[1]; play(false);
        state.layers.panels = false; state.layers.coast = false;
        state.filter = {}; state.filter[g[2]] = true;
        renderAll();
      }
    });
    $('deck').addEventListener('input', function (e) {
      if (e.target.id !== 'dock-range') return;
      var y = parseInt(e.target.value, 10);
      play(false);
      if (state.lens !== 'transition') setLens('transition');           // the chart row is not rebuilt here, so the drag goes on
      setYear(y);
    });
    $('tools').addEventListener('click', function (e) {
      var b = e.target.closest('[data-tool]'); if (!b) return;
      var k = b.dataset.tool;
      if (k === 'home') homeView(); else if (k === 'top') toggleTop(); else if (k === 'zin') zoom(1); else if (k === 'zout') zoom(-1);
      else if (k === 'sun') toggleSun();
      else if (k === 'deck') { state.deck = !state.deck; store('heattwin-dakhla-deck', state.deck ? '1' : '0'); document.body.classList.toggle('no-deck', !state.deck); renderTools(); scene.requestRender(); }
      else if (k === 'full') { try { var req = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); if (req && req.catch) req.catch(function () {}); } catch (err) { /* refused by the host page */ } }
    });
    $('sun-pop').addEventListener('click', function (e) { var b = e.target.closest('[data-day]'); if (b) { state.sun.day = b.dataset.day; renderSun(); applySun(); renderBar(); } });
    $('sun-pop').addEventListener('input', function (e) {
      if (e.target.id === 'sun-range') { state.sun.hour = parseFloat(e.target.value); $('sun-hour').textContent = hourText(state.sun.hour); applySun(); renderBar(); }
      else if (e.target.id === 'sun-shadows') { state.sun.shadows = e.target.checked; applySun(); }
    });
    $('tour').addEventListener('click', function (e) {
      if (e.target.closest('[data-next]')) { if (tourStep >= t.tourSteps.length - 1) endTour(); else { tourStep++; setLens(LENSES[tourStep]); renderTour(); } }
      else if (e.target.closest('[data-skip]') || e.target === $('tour')) endTour();
    });
    $('modal').addEventListener('click', function (e) { if (e.target.closest('[data-close]') || e.target === $('modal')) $('modal').hidden = true; });
    document.addEventListener('keydown', function (e) {
      if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) && $('modal').hidden && $('tour').hidden) { e.preventDefault(); input.focus(); input.select(); return; }
      if (e.key !== 'Escape') return;
      if (!$('modal').hidden) $('modal').hidden = true; else if (!$('tour').hidden) endTour(); else if (!$('sun-pop').hidden) toggleSun(); else if (state.sel) select(null);
    });
    window.addEventListener('resize', function () { scene.requestRender(); });
  }

  function fail(err) {
    if (window.console) console.error(err);
    var box = document.querySelector('.loader-box'); box.classList.add('err');
    $('loader-text').textContent = L[state.lang].loadError;
    $('loader').classList.remove('done');
  }

  // ------------------------------------------------------------------ start
  function start() {
    $('loader-text').textContent = t.loading;
    renderBar();
    var json = function (u) { return fetch(u).then(function (r) { if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); }); };
    Promise.all([json('data/summary.json'), json('data/basemap.json'), document.fonts ? document.fonts.load('600 15px "Bricolage Grotesque"').catch(function () {}) : null]).then(function (res) {
      summary = res[0]; basemap = res[1];
      initScene();
      homeView(0);
      return loadTilesets();
    }).then(function () {
      addLabels(); initPicking(); wire();
      $('loader-text').textContent = t.loadingTiles;
      applyStyles();
      return Promise.all([readTable(ts.buildings), readTable(ts.streets)]);
    }).then(function (tabs) {
      rows.buildings = tabs[0]; rows.streets = tabs[1];
      rows.buildings.forEach(function (r) { byId[r.building_id] = r; });
      setLens(state.lens);
      homeView(0);
      $('hint').hidden = false;
      $('loader').classList.add('done');
      window.heattwin = { state: state, scene: scene, tilesets: ts, rows: rows, select: select, pickAt: pickAt, flyTo: flyTo };
      if (qs.get('tour') !== '0' && !store('heattwin-dakhla-tour')) startTour();
    }).catch(fail);
  }
  if (!C) fail(new Error('CesiumJS did not load')); else start();
})();
