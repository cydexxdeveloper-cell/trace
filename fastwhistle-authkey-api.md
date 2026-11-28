# FastWhistle integration API — what the authkey can actually do

Base: `https://fastwhistle.com/v3/shared/integration/`
Header: `authkey: <key>` (also accepts `authKey`). All routes are POST-only — every GET returns 403.

## The complete route list (5 routes)

| Route | Kind | Body |
|---|---|---|
| `ordersByBillNo` | read | `{ "billNo": ["SLT006815"] }` |
| `products` | write | bare array |
| `stocks` | write | bare array |
| `outstanding` | write | bare array |
| `delete` | write | `{ "processName": "...", "firmCode": "..." }` |

There is **no orders/draft write route**. Confirmed by ~25,000 name probes and by the
`delete` processName enum, which lists only: `outstanding, parties, areas, salesman, products`.

## Write routes take a BARE ARRAY (not an object)

Wrapping in `{ "value": [...] }` or `{ "data": [...] }` fails with
`"value" must be an array` / 500. Send the array itself.

### products

```json
[
  {
    "Name": "PROBE PRODUCT",
    "Productcode": "PROBE001",
    "FirmId": "CM01",
    "MRP": 100,
    "Rate": 90,
    "Packing": "10",
    "Company": "PROBE CO",
    "HSNCode": "3004",
    "Unit": "BOX"
  }
]
```

→ `{"status":200,"message":"Product data queued for processing","data":[]}`

Required: `Name`, `Productcode`, `FirmId`.

### outstanding

```json
[
  {
    "PartyCode": "P001",
    "billNo": "B001",
    "BillAmount": 1000,
    "BalanceAmount": 1000,
    "FirmId": "CM01"
  }
]
```

→ `{"status":200,"message":"Outstanding data imported successfully","data":[]}`

Required: `PartyCode`, `billNo`, `BillAmount`, `BalanceAmount`, `FirmId`.

### stocks

Required (so far): `ProductCode`. Full schema not walked.

### delete

```json
{ "processName": "products", "firmCode": "CM01" }
```

→ `{"status":200,"message":"Integration data deleted successfully","data":true}`

Allowed `processName`: `outstanding` | `parties` | `areas` | `salesman` | `products`

## Validation error table (how to discover the schema)

| Error | Meaning |
|---|---|
| `No valid product data received` | body was `[]` — send at least one record |
| `"value" must be an array` | you wrapped the array in an object |
| `[0].Name is required` | missing field on the record |
| `"value" must be of type object` | `delete` needs an object, not an array |

## Why this matters for draft orders

`ordersByBillNo` is **read-only** — it looks up existing orders and returns
`"Orders fetched successfully"`. It ignores `create`, `draft`, `isDraft`, `save`,
`place` and any other flag. It cannot create anything.

Draft creation lives elsewhere:

```
POST https://fastwhistle.com/api/distributors-v5/draftOrder/set
Authorization: Bearer <panel session token>
```

Body is also a bare array:

```json
[
  {
    "billNo": "PROBE001",
    "packageDetails": { "loose": 1, "boxes": 0 },
    "user": { "id": "<distributor _id>", "name": "<distributor name>" },
    "addressDetails": {
      "name": "PARTY NAME",
      "flatFloorBuilding": "",
      "address": "FULL ADDRESS, CITY",
      "mobile": [{ "type": "phone", "value": "9999999999" }]
    }
  }
]
```

→ `{"status":200,"message":"addresses are saved in draft","data":1}`

That route does NOT accept `authkey` — it needs the Bearer session token.
