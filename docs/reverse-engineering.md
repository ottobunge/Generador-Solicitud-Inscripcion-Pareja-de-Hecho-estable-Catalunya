# JUS007CERT reverse-engineering notes

Source inspected: a freshly downloaded JUS007CERT form. The source PDF, checksum,
session identifier and extracted packets are intentionally excluded from the repository.

This document records the acceptance-sensitive findings used by the generator. It
distinguishes values observed in the PDF from behavior inferred by following its XFA
JavaScript. The generated test file contains synthetic identity data and is not a real
application.

## 1. PDF container

- PDF 1.7 with one conventional fallback page.
- Producer/creator: Adobe LiveCycle Designer 11.0; original creation date 2021-09-27.
- The catalog sets `/NeedsRendering true` and has an `/AcroForm` whose ordinary
  `/Fields` array is empty. The actual form is XFA, not AcroForm widgets.
- `/AcroForm/XFA` is a packet-name/stream-reference array.
- `/Perms/UR3` contains an Adobe Reader Extensions signature. Its byte range is
  `[0 444516 449134 37080]`. The declared rights include full save, fill, import,
  export, standalone/online submission, and template spawning.
- Consequently, rewriting or serializing the complete file is unsafe: it changes the
  signed original revision. A form save must append a new PDF revision.

## 2. XFA packet inventory

The decoded XFA array contains these packets:

| Packet | Object | Decoded bytes | Purpose |
|---|---:|---:|---|
| preamble | 1 | 163 | XDP opening wrapper |
| config | 2 | 2,225 | renderer/runtime configuration |
| template | 3 | 1,651,767 | layout, bindings, schema and JavaScript |
| localeSet | 4 | 4,852 | locale formatting rules |
| datasets | 5 | 64,752 | configuration and submitted business data |
| connectionSet | 6 | 414 | service connection metadata |
| xmpmeta | 7 | 1,389 | XMP metadata |
| xfdf | 8 | 85 | XFDF wrapper |
| form | 58 | 36,358 | saved XFA runtime/layout state |
| postamble | 9 | 11 | XDP closing wrapper |

The template identifies itself as version `8.1.1.2188.1.406459.359820`; the business
form version written during validation is `2016`. It asks for Adobe Reader 9.3 or
newer, but its initialization behavior is no longer reliable in current readers.

There are 55 named JavaScript script objects and 120 inline event/validation scripts
(175 script nodes in total), all JavaScript and no FormCalc. There are also three
PDF-level JavaScript actions; those only check the Adobe/XFA plug-in version. The local
extraction tool writes a machine-readable `manifest.json` and every script to a
caller-selected, Git-ignored directory.

## 3. Dataset and anti-replay state

The authoritative submission payload is the `datasets` packet. Its root data record is
`GSIT_PICA_GRO_SOLLICITUD`, under the Generalitat solicitation namespace. The initial
packet also contains `dd:dataDescription`, which defines ordering, optional nodes and
required attributes.

Each supplied file contains a 30-character hexadecimal
`ControlRepetits/Identificador`, an eight-digit `ControlRepetits/DataCaducitat`, and the
tariffs valid for that instance. These values must be extracted from the user's own
fresh download and must never be committed or hard-coded.

The prior bundled PDF differed in the anti-replay identifier and PDF revision ID even
though its template and configuration were otherwise the same. This is why the app can
accept a freshly downloaded base PDF and extracts its own datasets, tariff, identifier
and expiry instead of hard-coding them.

The saved `form` packet is not a substitute for the business data. In this source it
largely represents the failed/no-supported-reader initialization state: configuration
and browser-warning panels are visible while the applicant and validation panels are
hidden. The portal-facing values belong in `datasets`.

## 4. Validation behavior reconstructed from XFA JavaScript

The form-specific validation map has one explicit applicant rule:
`validarInfoContacte`. The generic framework additionally validates required fields,
identifiers, notification data, payment selection, and the data-protection confirmation.
It does not reject a Spanish address merely because the legacy address web service did
not normalize it.

The validation click handler first calls
`assignarValorsContacte(oPanellRequeridor)`. This is easy to miss because it sits in the
button event rather than `validarFormulari()`: it deep-clones the active applicant node
into `Cos.InfoServei.DadesContacte`, sets its `tipusUsuari`, and clears only the clone's
`RebreAvisos` value.

On successful validation, the original scripts then perform these material changes:

1. clean hidden and inapplicable nodes;
2. fill document-country defaults (`ES` / `España` for a Spanish NIF);
3. fill address country defaults and the `normalitzada` attribute;
4. assign applicant/signatory and representation attributes;
5. couple electronic notification to electronic certificate format;
6. copy applicant identity into the header;
7. add destination and functional-classification header values;
8. select and lock the sole available tariff;
9. write `VersioFormulari=2016` and `EsBloquejat=true`;
10. retain the applicant clone under `InfoServei.DadesContacte` as part of the bound
    submission data.

The lockable-field CSV, the LOPD checkbox, button access/presence, and save bookkeeping
are unbound UI fields in the separate XFA `form` packet. `TXT_ES_BLOQUEJAT`, in
contrast, is bound to `DadesTramit.EsBloquejat` and is therefore materialized in
`datasets`.

The web generator reproduces those data mutations before serialization. It always
generates the online, validated state; it does not expose a partly filled/unvalidated
submission mode.

## 5. Important conditional structures

- `Requeridor` is a private individual with `tipusUsuari="particular"` and
  `validarRepresentacio="false"`. Its `Particular` child receives
  `esSignatari="false"` in this non-mandatory-PDF-signature flow.
- When `BtnSollicita=M` (the applicant is a member), the member detail panel is hidden
  and cleared. `DadesPersona` must not duplicate the applicant.
- When `BtnSollicita=H` (legal heir), `DadesPersona` is required to identify the member
  of the couple and supporting evidence must be provided with the submission.
- Accepting electronic notification forces `FormatCertificat=E`; declining it forces
  `FormatCertificat=P`.
- Notification email and mobile are populated and required only when electronic
  notification is accepted.
- `LocalitatData` is required structurally by the embedded description, but its
  `Localitat` and `Data` fields remain empty in the online flow. They are manual-signing
  fields for the separate presencial modality.
- The hidden payment state begins as
  `<Pagament tipusMitja="03" realitzaPagament="false"/>`. The OVT adds the RIN/payment
  concept later; a client-generated RIN would be incorrect.

## 6. Address model

The PDF uses several unrelated code systems whose field names are misleading:

| Component | Stored value |
|---|---|
| address country, Spain | legacy INE-like code `108` |
| identity-document country, Spain | ISO alpha code `ES` |
| province, Barcelona | `08` |
| comarca, Barcelonès | `13` |
| municipality, Barcelona | `08019` |
| via type, Avenida/Avinguda | Arvato code `AV` |

Using ISO numeric `724` for the address country was a generator bug. The embedded
function `assignarValorsAdrecaPais` explicitly supplies `108`, and the form's country
table maps `108` to Spain.

The original Gencat SOAP endpoint was tested with neutral address fixtures and several
accent/article variants. Some Arvato codes normalize only when paired with the Catalan
description—for example `AV/Avinguda` or `CA/Carrer`—even when the header says
`Idioma=es_ES`.

The web client therefore tries the user's localized label first and then the Catalan
label from the PDF's own lookup table. It only stores `normalitzada="true"` after a real
positive service response, and preserves the service-returned type description in the
XFA. Editing any address field invalidates that result.

## 7. Incremental save implementation

`src/lib/pdf.ts` loads the base only to discover the current datasets reference, root,
info, trailer ID and previous xref offset. Generation then appends:

1. a new generation of the existing datasets stream object, Flate-compressed;
2. a new xref stream describing the datasets object and itself;
3. a trailer chain using `/Prev`, preserving the first file ID and assigning a new
   second/revision ID;
4. `startxref` and `%%EOF`.

Verification reopens the result and asserts:

- every base byte remains an exact prefix of the output;
- the output is longer and therefore contains an appended revision;
- the active datasets packet exactly equals the requested XML after decompression;
- the catalog still exposes `/Perms`.

The official freshly downloaded PDF is itself incremental. Its final revision rewrites
datasets object 5 and uses a compressed xref stream with `/W[1 3 1]`,
`/DecodeParms<</Columns 5/Predictor 12>>`, and `/Filter/FlateDecode`. The first web
outputs instead emitted a standards-valid but different uncompressed `/W[1 4 2]` xref
stream. Modern PDF parsers accepted it, but the rejection persisted. The generator now
uses the official five-byte rows, PNG Up filter bytes, and level-9 Flate compression.

This matches the official incremental-update profile and avoids invalidating the Reader
Extensions signature-covered bytes. Revision IDs and incidental unbound XFA runtime
state can still differ while the logical payload and signed base remain equivalent.

## 8. Likely rejection causes fixed

The pre-existing generator had multiple portal-visible discrepancies:

- address country `724` instead of `108`;
- numeric address-country list reused for identity-document countries;
- missing `normalitzada="false"` when the service did not verify;
- missing `validarRepresentacio="false"`;
- `DadesPersona` emitted in the wrong request mode;
- online requests populated manual signature location/date;
- presencial-only attachment state emitted in online requests;
- notification and certificate formats could contradict one another;
- generated data could be left unvalidated;
- the saved datasets stream was uncompressed and the revision ID was not advanced;
- editing an address did not revoke its previously verified status.
- `Cos.InfoServei.DadesContacte` was left as an empty placeholder instead of receiving
  the applicant clone written by the validation button;
- the appended xref stream used `/W[1 4 2]` without the official predictor/Flate
  encoding.

Each of these is corrected in the current code and covered either by generation-time
assertions or by the synthetic PDF verification script. `scripts/validate-pdf.ts`
also audits an arbitrary generated file without displaying personal data. The corrected
synthetic output passes the acceptance-oriented checks, with one explicit warning about
unbound UI-only form state.

## 9. Remaining external boundary

The test suite can prove PDF syntax, incremental preservation, active XFA data and the
reconstructed validation state. Only the OVT can decide whether a particular
anti-replay identifier is still unused, belongs to the active browser/session context,
and is accepted at submission time. For that reason the safest real workflow is to
download a fresh official form immediately before submission, load that file into the
app, fill the real identity/contact data, generate once, and submit that result through
the designated online procedure.
