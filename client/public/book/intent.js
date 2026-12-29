// Browser-only suggestions for an Air King intake form. This module never
// makes an appointment. Validate all fields, service coverage and slots on
// the server, and require a new confirmation after every edit.
const towns = ['Lathrop', 'Plattsburg', 'Cameron', 'Gower', 'Kearney', 'Smithville',
  'Lawson', 'Polo', 'Braymer', 'Turney', 'Trimble', 'Holt'];
const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const numbers = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const pad = n => String(n).padStart(2, '0');
const dayOffset = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const monthDate = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? (?:the )?(\d\d?)(?:st|nd|rd|th)?\b(?:,? (\d{4}))?/i;
const shortDate = /\b(\d\d?)\/(\d\d?)(?:\/(\d{4}))?\b/;
const isoDate = /\b\d{4}-\d{2}-\d{2}\b/;
const weekday = /\b(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/i;
const danger = /\b(?:carbon monoxide|co (?:detector|alarm|leak|poisoning|alert)|c[ .]o[ .]?(?:detector|alarm)|gas (?:leak\w*|odor|smell\w*|fumes?)|leak\w* (?:natural |propane )?gas|(?:smell\w*|odor|reek\w*|scent) (?:\w+ ){0,4}(?:gas|propane|rotten eggs?|burning|smoke)|rotten eggs?|burning (?:smell|odor|wires?|plastic)|smoke|smoking|fire|flames? (?:are )?(?:coming|shooting)|sparking|sparks|explosion|danger(?:ous)?|unsafe|hissing gas|burning gas|gas fumes|carbon dioxide alarm)\b/i;
const priority = /\b(?:urgent(?:ly)?|asap|a\.s\.a\.p|emergenc(?:y|ies)|immediat(?:e|ely)|right (?:now|away)|as (?:soon|quickly|fast) as possible|(?:come|help|someone|service|technician|tech|repair|out) (?:me )?now|need (?:it|a tech|you|someone) now)\b/i;
const unsupported = /\b(?:duct ?clean\w*|air ducts?|dryer vents?|clean (?:\w+ ){0,3}ducts?|tune[ -]?ups?|maintenance|inspection|new (?:system|furnace|unit|ac|air conditioner|construction|build|house)|install(?:ation|ing)?|replace(?:ment)?|estimates?|quotes?|water heater|refrigerat\w+|plumb\w+|commercial|boiler|dehumidifier|humidifier|indoor air quality|warranty|billing|reschedule|cancel my (?:appointment|booking))\b/i;
const heating = /\b(?:furnace|heating|heater|heat(?: pump)?|cold air (?:from|when)|house is cold|freezing inside)\b/i;
const cooling = /\b(?:a[. /-]?c|air ?cond(?:ition(?:er|ing))?|cool(?:ing)?|warm air|hot air|house is hot|hot inside)\b/i;
const approval = /^(?:yes(?: please)?|(?:yes )?(?:i confirm|confirm(?: (?:it|that|booking|the booking|my booking|the appointment|my appointment))?|book (?:it|that|the appointment)|go ahead and book it)(?: please)?)$/i;
const ending = /^(?:(?:thanks|thank you) )?(?:good ?bye|bye(?: bye)?|hang up|stop|(?:end|close|finish|stop) (?:the )?(?:call|chat|session|conversation|voice chat)|i'm done|that's all)(?: please)?$/i;
const decline = /^(?:please )?(?:no|nope|no thanks|not yet|never ?mind|cancel(?: (?:it|that|the booking|the appointment))?|don't book(?: it)?|do not book(?: it)?|start over)(?: please)?$/i;

function dayOf(text, { today, date }) {
  if (!today || !isoDate.test(today)) return;
  const literal = text.match(isoDate)?.[0];
  if (literal) return literal;
  const md = text.match(monthDate) || text.match(shortDate);
  if (md) {
    const month = +md[1] || monthNames.indexOf(md[1].slice(0, 3).toLowerCase()) + 1;
    const suffix = '-' + pad(month) + '-' + pad(+md[2]);
    return (md[3] || +today.slice(0, 4) + (suffix < today.slice(4) ? 1 : 0)) + suffix;
  }
  if (/\bday after tomorrow\b/i.test(text)) return dayOffset(today, 2);
  if (/\btomorrow\b/i.test(text)) return dayOffset(today, 1);
  if (/\b(?:today|this morning|this afternoon)\b/i.test(text)) return today;
  const day = text.match(weekday);
  if (day) {
    const now = new Date(today + 'T00:00:00Z').getUTCDay();
    const target = dayNames.indexOf(day[1].slice(0, 3).toLowerCase());
    if (/\bnext week\b/i.test(text)) return dayOffset(today, 7 - ((now + 6) % 7) + ((target + 6) % 7));
    return dayOffset(today, (target - now + 7) % 7 || (/\bthis\b/i.test(text) ? 0 : 7));
  }
  if (/\bnext week\b/i.test(text)) return dayOffset(today, 7);
  if (/\b(?:next day|following day|day later)\b/i.test(text)) return dayOffset(date || today, 1);
}

function timeOf(text, period) {
  const clean = text.toLowerCase().replace(monthDate, '').replace(shortDate, '').replace(isoDate, '')
    .replace(/\b([ap])\.? ?m\.?(?!\w)/g, '$1m')
    .replace(/\b(?:noon|midday)\b/g, '12pm')
    .replace(/\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g,
      word => numbers.indexOf(word))
    .replace(/\b(\d\d?) (fifteen|thirty|forty[- ]five|15|30|45)\b/g, (_, h, m) =>
      h + ':' + (m === 'fifteen' ? '15' : m === 'thirty' ? '30' : m.startsWith('forty') ? '45' : m))
    .replace(/\bhalf past (\d\d?)\b/g, '$1:30').trim();
  const match = [...clean.matchAll(/\b(\d\d?)(?::([0-5]\d) *(am|pm)?| *(am|pm|o'?clock))\b/g)].at(-1)
    || [...clean.matchAll(/(?:^|\b(?:at|around|about|for|make (?:it|that)|to|try|take|do|prefer|today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day) )(\d\d?)\b(?![.:/]\d| (?:days?|weeks?|hours?|minutes?|degrees?|years?))/g)].at(-1);
  if (!match) return;
  const marker = match[3] || match[4];
  let h = +match[1];
  if (h > 23 || ((marker === 'am' || marker === 'pm') && (h > 12 || !h))) return;
  if (marker === 'am' || (period === 'morning' && marker !== 'pm')) h = h === 12 ? 0 : h;
  else if (h && h < 12 && (marker === 'pm' || h < 7 || period === 'afternoon')) h += 12;
  return pad(h) + ':' + (match[2] || '00');
}

function contacts(raw, out, field) {
  let source = raw.replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/ig, email => {
    out.email = email.toLowerCase();
    return ' , ';
  });
  if (!out.email) source = source.replace(/\b([\w+-]+(?: dot [\w+-]+)*) at ([\w-]+(?: dot [\w-]+)+)\b/ig, email => {
    out.email = email.toLowerCase().replace(' at ', '@').replaceAll(' dot ', '.');
    return ' , ';
  });
  source = source.replace(/(?<!\d)(?:\+?1[ .-]*)?\(?\d{3}\)?[ .-]*\d{3}[ .-]*\d{4}(?!\d)/g, phone => {
    out.phone = phone.replace(/\D/g, '').slice(-10);
    return ' , ';
  });
  if (!out.phone) source = source.replace(/\b(?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|\d)[ -]*){10,11}\b/gi, phone => {
    const digits = phone.trim().toLowerCase().split(/[ -]+/).map(s => s === 'oh' ? 0 : isNaN(+s) ? numbers.indexOf(s) : s).join('');
    if (!/^1?\d{10}$/.test(digits)) return phone;
    out.phone = digits.slice(-10);
    return ' , ';
  });
  // Remove street numbers before interpreting times. Leave potential
  // apartment/unit numbers attached to the street.
  const street = /\b\d{1,6} +(?:(?:[nesw]{1,2} )?(?:county road|state route|route|highway|hwy|mo)[ -][a-z\d-]+|(?:[A-Za-z0-9.'-]+ ){1,5}(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|circle|cir|court|ct|boulevard|blvd|place|pl|way|terrace|ter|trail|trl|parkway|pkwy|highway|hwy))\b\.?(?:,? +(?:apt\.?|apartment|unit|suite|#) *[\w-]+)?/i;
  const address = source.match(street) || ((field === 'street' || /\baddress\b/i.test(source))
    && source.match(/\b\d{1,6} +[a-zA-Z.'-]+(?: [a-zA-Z.'-]+){0,3}(?=,|$)/));
  if (address) {
    out.street = address[0];
    source = source.replace(address[0], ' , ');
  }
  const cities = source.match(new RegExp('\\b(?:' + towns.join('|') + ')\\b(?! +(street|st|road|rd|drive|dr|lane|ln)\\b)', 'ig')) || [];
  const city = cities.slice().reverse().find(c => field === 'city' || (out.street && source.lastIndexOf(c) >= address.index) || /^\s*[\w]+[,.]?(?: (?:MO|Missouri))?(?: \d{5})?$/i.test(source)
      || new RegExp('\\b(?:in|near|from|city is|town is) +' + c + '\\b', 'i').test(source));
  if (city) {
    out.city = towns.find(t => t.toLowerCase() === city.toLowerCase());
    const start = source.lastIndexOf(city);
    source = source.slice(0, start) + ' , ' + source.slice(start + city.length).replace(/^,? (?:MO|Missouri)\b/i, '');
  }
  if (field === 'zip' || out.city || /\bzip\b/i.test(source)) {
    source = source.replace(/\b(?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|\d)[ -]*){5}\b/gi,
      digits => digits.trim().toLowerCase().split(/[ -]+/).map(s => s === 'oh' ? 0 : isNaN(+s) ? numbers.indexOf(s) : s).join(''));
  }
  const zip = source.match(/\b(\d{5})(?:-\d{4})?\b(?! +(?:[a-z]+ ){1,4}(?:st|street|rd|road)\b)/i);
  if (zip && (field === 'zip' || out.street || out.city || /zip|^\d{5}$/i.test(source))) {
    out.zip = zip[1];
    source = source.replace(zip[0], ' , ');
  }
  const lead = /\b(?:my name(?:'s| is)|i'm|i am|it's|this is|under the name(?: of)?|name is|change (?:my |the )?name to|name:?) +/i;
  const explicit = source.match(lead);
  if (explicit || field === 'name' || out.phone) {
    const rest = explicit ? source.slice(explicit.index + explicit[0].length) : source;
    const name = rest.trim().split(/[,;!?.]|\s+(?:at|on|in|and|for|from|my|phone|number|address|email|tomorrow|today|please|instead|i|we)\b/i)[0].trim();
    if (/^[\p{L}]['\p{L}-]*(?: [\p{L}]['\p{L}-]*){0,3}$/u.test(name) && !weekday.test(name)
      && !/^(?:at|in|from|near|on|by|out|available|the|a|and|for|after|before|here)\b/i.test(name)
      && !/\b(yes|ok|no|thanks|confirm|actually|need|want|looking|can|could|me|please|my|it's|i|i'm|have|change|tomorrow|today|instead|morning|afternoon|heating|furnace|heat|ac|air|cooling|repair|not|out|broken|cold|hot|having|calling|schedule|book|address|email|number|phone|call|help|appointment|first|available|opening|am|pm)\b/i.test(name)) {
      out.name = name;
      source = source.replace((explicit?.[0] || '') + name, ' , ');
    }
  }
  return source.replace(/\s+/g, ' ').trim().replace(/^[, ]+|[, ]+$/g, '');
}

export function parseRequest(input, context = {}) {
  const raw = String(input || '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  const { field, reviewing, times = [] } = context;
  const standalone = raw.replace(/[.!]+$/, '').replace(/, /g, ' ').trim();
  if (danger.test(raw) || /\bCO\b/.test(raw) || /^co[.!]?$/i.test(raw)) return { action: 'emergency' };
  if (priority.test(raw)) return { action: 'urgent' };
  if (unsupported.test(raw)) return { action: 'manual' };
  if (ending.test(standalone)) return { action: 'end' };
  if (decline.test(standalone)) return { action: 'cancel' };
  if (approval.test(standalone)) return reviewing === true ? { action: 'confirm' } : {};

  const out = {};
  const source = contacts(raw, out, field);
  const text = source.replace(/\b(?:not|no,? not) (?:on |at |the )?(?:\w+|\d+:\d+)(?: ?[ap]m)?\b(?! (?:working|blowing|heating|cooling))/gi,
    phrase => weekday.test(phrase) || /today|tomorrow|morning|afternoon|\d/.test(phrase) ? ' ' : phrase);
  const serviceText = heating.test(text) && cooling.test(text)
    ? text.replace(/\b(?:not|instead of) (?:the |my )?(?:furnace|heater|heating|cooling|ac|air conditioner)\b/gi, '')
    : text;
  const heat = heating.exec(serviceText);
  const cool = cooling.exec(serviceText);
  if (heat || cool) {
    // The named appliance takes priority over the air it is blowing.
    const ac = /\b(?:a[. /-]?c|air ?cond\w*)\b/i.test(serviceText);
    const furnace = /\b(?:furnace|heater)\b/i.test(serviceText);
    out.service = (ac && !furnace) || (!furnace && cool && (!heat || cool.index < heat.index))
      ? 'Cooling repair' : 'Heating repair';
  }
  const date = dayOf(text, context);
  if (date) out.date = date;
  const morning = /\bmornings?\b/i.test(text);
  const afternoon = /\bafternoons?\b/i.test(text);
  if (/\b(?:any ?time|whenever|either|all day|any opening|all times)\b/i.test(text) || (morning && afternoon)) out.period = 'any';
  else if (morning || afternoon) out.period = morning ? 'morning' : 'afternoon';
  const time = timeOf(text, out.period);
  if (time) out.time = time;
  else if (/\b(?:first (?:available|opening|one|slot|time|appointment)|earliest|soonest|next available)\b/i.test(text)) {
    const first = times.find(t => out.period === 'morning' ? t < '12:00' : out.period === 'afternoon' ? t >= '12:00' : true);
    if (!first || (date && date !== context.date)) out.action = 'first';
    else out.time = first;
  }

  const symptom = /\b(?:no (?:heat|cool\w*|air)|won't|can't|not (?:running|working|turning|starting|blowing|functioning|coming|kicking|heating|cooling)|isn't|doesn't|stopped|broken|malfunction\w*|out|leak\w*|freez\w*|frozen|icy|ice|noise|noisy|loud|buzz\w*|click\w*|rattl\w*|blow\w*|wonky|dead|hot|cold|warm|short cycl\w*|fail\w*|quit|down|weak|strange|error|tripp\w*)\b/i;
  const description = text.split(/(?:[.!?] +|[,;] +|\b(?:today|tomorrow|this morning|this afternoon|next week|next (?:mon|tues|wednes|thurs|fri|satur|sun)day|my name|my phone|my address|my email|can you|could you|schedule me|please (?:come|send|book)|i (?:need|want) (?:someone|a tech))\b)/i)
    .find(part => symptom.test(part));
  if (description || (field === 'issue' && !Object.keys(out).length)) {
    const issue = (description || text).trim().replace(/^and +/i, '').replace(/[, .!;:-]+$/, '')
      .replace(/ +(?:in|at|on|for|and|near|from)$/i, '');
    if (issue && !/^(?:actually )?(?:cooling not heating|heating not cooling)$/i.test(issue)) out.issue = issue;
  }
  return out;
}
