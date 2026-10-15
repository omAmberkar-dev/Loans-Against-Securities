/*
 * The form's country names and SAP's country key (LAND1, ISO 3166 alpha-2) for each. The
 * customer request table stores the key; the screens show the name. Every name in
 * vendor-request-rules.mjs COUNTRIES has a row here (a test checks it).
 */
const PAIRS = `India IN|Afghanistan AF|Albania AL|Algeria DZ|Andorra AD|Angola AO|Antigua and Barbuda AG|Argentina AR|Armenia AM|Australia AU|Austria AT|Azerbaijan AZ|Bahamas BS|Bahrain BH|Bangladesh BD|Barbados BB|Belarus BY|Belgium BE|Belize BZ|Benin BJ|Bhutan BT|Bolivia BO|Bosnia and Herzegovina BA|Botswana BW|Brazil BR|Brunei BN|Bulgaria BG|Burkina Faso BF|Burundi BI|Cabo Verde CV|Cambodia KH|Cameroon CM|Canada CA|Central African Republic CF|Chad TD|Chile CL|China CN|Colombia CO|Comoros KM|Congo CG|Costa Rica CR|Croatia HR|Cuba CU|Cyprus CY|Czech Republic CZ|Democratic Republic of the Congo CD|Denmark DK|Djibouti DJ|Dominica DM|Dominican Republic DO|Ecuador EC|Egypt EG|El Salvador SV|Equatorial Guinea GQ|Eritrea ER|Estonia EE|Eswatini SZ|Ethiopia ET|Fiji FJ|Finland FI|France FR|Gabon GA|Gambia GM|Georgia GE|Germany DE|Ghana GH|Greece GR|Grenada GD|Guatemala GT|Guinea GN|Guinea-Bissau GW|Guyana GY|Haiti HT|Honduras HN|Hong Kong HK|Hungary HU|Iceland IS|Indonesia ID|Iran IR|Iraq IQ|Ireland IE|Israel IL|Italy IT|Ivory Coast CI|Jamaica JM|Japan JP|Jordan JO|Kazakhstan KZ|Kenya KE|Kiribati KI|Kuwait KW|Kyrgyzstan KG|Laos LA|Latvia LV|Lebanon LB|Lesotho LS|Liberia LR|Libya LY|Liechtenstein LI|Lithuania LT|Luxembourg LU|Macau MO|Madagascar MG|Malawi MW|Malaysia MY|Maldives MV|Mali ML|Malta MT|Marshall Islands MH|Mauritania MR|Mauritius MU|Mexico MX|Micronesia FM|Moldova MD|Monaco MC|Mongolia MN|Montenegro ME|Morocco MA|Mozambique MZ|Myanmar MM|Namibia NA|Nauru NR|Nepal NP|Netherlands NL|New Zealand NZ|Nicaragua NI|Niger NE|Nigeria NG|North Korea KP|North Macedonia MK|Norway NO|Oman OM|Pakistan PK|Palau PW|Palestine PS|Panama PA|Papua New Guinea PG|Paraguay PY|Peru PE|Philippines PH|Poland PL|Portugal PT|Qatar QA|Romania RO|Russia RU|Rwanda RW|Saint Kitts and Nevis KN|Saint Lucia LC|Saint Vincent and the Grenadines VC|Samoa WS|San Marino SM|Sao Tome and Principe ST|Saudi Arabia SA|Senegal SN|Serbia RS|Seychelles SC|Sierra Leone SL|Singapore SG|Slovakia SK|Slovenia SI|Solomon Islands SB|Somalia SO|South Africa ZA|South Korea KR|South Sudan SS|Spain ES|Sri Lanka LK|Sudan SD|Suriname SR|Sweden SE|Switzerland CH|Syria SY|Taiwan TW|Tajikistan TJ|Tanzania TZ|Thailand TH|Timor-Leste TL|Togo TG|Tonga TO|Trinidad and Tobago TT|Tunisia TN|Turkey TR|Turkmenistan TM|Tuvalu TV|Uganda UG|Ukraine UA|United Arab Emirates AE|United Kingdom GB|United States US|Uruguay UY|Uzbekistan UZ|Vanuatu VU|Vatican City VA|Venezuela VE|Vietnam VN|Yemen YE|Zambia ZM|Zimbabwe ZW`;

const byName = new Map();
const byCode = new Map();
for (const pair of PAIRS.split("|")) {
  const i = pair.lastIndexOf(" ");
  const name = pair.slice(0, i);
  const code = pair.slice(i + 1);
  byName.set(name, code);
  // Ivory Coast and a few others could share a key one day; the first name listed wins on the way back.
  if (!byCode.has(code)) byCode.set(code, name);
}

/** SAP's country key for a form country name, or undefined. */
export const countryCode = (name) => byName.get(String(name ?? "").trim());
/** The form's country name for a SAP country key; an unknown key is returned as it is. */
export const countryName = (code) => byCode.get(String(code ?? "").trim().toUpperCase()) || String(code ?? "").trim();
export const COUNTRY_NAMES = [...byName.keys()];
