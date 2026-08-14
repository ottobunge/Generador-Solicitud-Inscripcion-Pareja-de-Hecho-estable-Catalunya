export type DocumentType = 'nif' | 'nie' | 'passaport' | 'documentIdentitatEstranger';
export type CertificateRequester = 'M' | 'H';
export type CertificateFormat = 'E' | 'P';
export type CertificateLanguage = 'ca_ES' | 'es_ES' | 'an_ES';

export interface CodeName {
  code: string;
  name: string;
}

export interface AddressInput {
  viaCode: string;
  nomVia: string;
  numero: string;
  bloc: string;
  escala: string;
  pis: string;
  porta: string;
  cp: string;
  provCode: string;
  muniIne: string;
}

export interface NormalizedAddress {
  pais: CodeName;
  provincia: CodeName;
  comarca: CodeName;
  municipi: CodeName;
  codiPostal: string;
  tipusVia: CodeName;
  nomVia: string;
  numero: string;
  bloc: string;
  escala: string;
  pis: string;
  porta: string;
}

export interface PersonDocumentData {
  nom: string;
  cognom1: string;
  cognom2: string;
  tipusIdentificador: DocumentType;
  numIdentificador: string;
  paisDocumentCodi: string;
  paisDocumentNom: string;
}

export interface ApplicantData extends PersonDocumentData {
  email: string;
  mobil: string;
  fix: string;
  avisosEmail: boolean;
  serviceVerified: boolean;
  adrecaNorm: NormalizedAddress;
}

export interface PaymentOption {
  tipus: string;
  import: string;
}

export interface SubmissionData {
  requeridor: ApplicantData;
  notificacio: {
    autoritza: boolean;
    email: string;
    mobil: string;
  };
  certificat: {
    qui: CertificateRequester;
    idiomaId: CertificateLanguage;
    idiomaNom: string;
    format: CertificateFormat;
  };
  membre: Partial<PersonDocumentData>;
  presencial: boolean;
  signatura?: {
    localitat: string;
    dataISO: string;
  };
  adjuntHereuDescripcio: string;
  paymentsAvailable: PaymentOption[];
  paymentSelected: PaymentOption | null;
}

export interface FormControl {
  identifier: string;
  expiry: string;
  tramitId: string;
}

export interface NormalizerOk {
  status: 'ok';
  normalitzada: boolean;
  avisos: string[];
  adreca: NormalizedAddress;
  variant?: string;
  attempts?: NormalizerAttempt[];
  triedTipusViaNom?: string;
  triedNomVia?: string;
  triedCp?: string;
  triedNumero?: string;
  numeroDropped?: boolean;
  sweep?: string[];
}

export interface NormalizerKo {
  status: 'ko';
  codiError: string;
  missatge: string;
  variant?: string;
  attempts?: NormalizerAttempt[];
  sweep?: string[];
}

export interface NormalizerUnparseable {
  status: 'unparseable';
}

export interface NormalizerUnreachable {
  status: 'unreachable';
  attempts: NormalizerAttempt[];
  sweep?: string[];
}

export type ParsedNormalizerResponse = NormalizerOk | NormalizerKo | NormalizerUnparseable;
export type NormalizerResult = NormalizerOk | NormalizerKo | NormalizerUnreachable;

export interface NormalizerAttempt {
  variant: string;
  http?: number;
  parsed?: ParsedNormalizerResponse;
  raw?: string;
  error?: string;
}

export interface NormalizerOptions {
  fetchImpl?: typeof fetch;
  DOMParserImpl?: XmlDomParserConstructor;
  log?: (message: string) => void;
  onlyVariant?: number;
}

export interface XmlElementLike {
  textContent: string | null;
  getElementsByTagName(name: string): ArrayLike<XmlElementLike>;
  getElementsByTagNameNS(namespace: string, localName: string): ArrayLike<XmlElementLike>;
}

export interface XmlDocumentLike {
  documentElement: unknown;
  getElementsByTagName(name: string): ArrayLike<XmlElementLike>;
  getElementsByTagNameNS(namespace: string, localName: string): ArrayLike<XmlElementLike>;
}

export interface XmlDomParserLike {
  parseFromString(source: string, mimeType: string): XmlDocumentLike;
}

export interface XmlDomParserConstructor {
  new (): XmlDomParserLike;
}
