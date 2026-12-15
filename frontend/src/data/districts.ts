/** Odisha's 30 districts as UPPERCASE codes (never free text - spec section 4). */
export interface District {
  code: string;
  label: string;
}

export const ODISHA_DISTRICTS: District[] = [
  { code: "ANGUL", label: "Angul" },
  { code: "BALANGIR", label: "Balangir" },
  { code: "BALASORE", label: "Balasore" },
  { code: "BARGARH", label: "Bargarh" },
  { code: "BHADRAK", label: "Bhadrak" },
  { code: "BOUDH", label: "Boudh" },
  { code: "CUTTACK", label: "Cuttack" },
  { code: "DEOGARH", label: "Deogarh" },
  { code: "DHENKANAL", label: "Dhenkanal" },
  { code: "GAJAPATI", label: "Gajapati" },
  { code: "GANJAM", label: "Ganjam" },
  { code: "JAGATSINGHPUR", label: "Jagatsinghpur" },
  { code: "JAJPUR", label: "Jajpur" },
  { code: "JHARSUGUDA", label: "Jharsuguda" },
  { code: "KALAHANDI", label: "Kalahandi" },
  { code: "KANDHAMAL", label: "Kandhamal" },
  { code: "KENDRAPARA", label: "Kendrapara" },
  { code: "KENDUJHAR", label: "Kendujhar" },
  { code: "KHORDHA", label: "Khordha" },
  { code: "KORAPUT", label: "Koraput" },
  { code: "MALKANGIRI", label: "Malkangiri" },
  { code: "MAYURBHANJ", label: "Mayurbhanj" },
  { code: "NABARANGPUR", label: "Nabarangpur" },
  { code: "NAYAGARH", label: "Nayagarh" },
  { code: "NUAPADA", label: "Nuapada" },
  { code: "PURI", label: "Puri" },
  { code: "RAYAGADA", label: "Rayagada" },
  { code: "SAMBALPUR", label: "Sambalpur" },
  { code: "SUBARNAPUR", label: "Subarnapur" },
  { code: "SUNDARGARH", label: "Sundargarh" },
];

export const CROP_TYPES = [
  "PADDY",
  "MAIZE",
  "GROUNDNUT",
  "MUSTARD",
  "BLACKGRAM",
  "GREENGRAM",
  "SESAMUM",
  "COTTON",
  "JUTE",
  "SUGARCANE",
  "VEGETABLES",
  "POTATO",
  "MANGO",
  "CASHEW",
  "OTHER",
] as const;
