# FastWhistle — Create Draft Order

## Endpoint

```
POST https://fastwhistle.com/api/distributors-v5/draftOrder/set
Content-Type: application/json
Authorization: Bearer <session-token>
```

## Body = bare array (NOT wrapped in an object)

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

`addressDetails.id` is optional — omit it to create a new draft address.

## Success response

```json
{ "status": 200, "message": "addresses are saved in draft", "data": 1 }
```

## Duplicate bill number

```json
{ "status": 200, "message": "selected addresses have same bill number as draft list.", "data": ["PROBE001"] }
```

## Validation errors observed (walk order)

| Error | Meaning |
|---|---|
| `"value" must be an array` | body was an object — send a bare array |
| `"[0].billNo" is required` | missing billNo |
| `"[0].billNo" must be a string` | billNo must be a string, not array |
| `"[0].packageDetails.loose" is required` | need packageDetails |
| `"[0].user" must be of type object` | user must be object |
| `"[0].user.id" is required` | user needs id |
| `"[0].user.name" is required` | user needs name |
| `Cannot read properties of undefined (reading 'id')` | missing `addressDetails` |
| `"[0].addressDetails.name" is required` | addressDetails needs name |

## Related routes (same auth)

```
POST /api/distributors-v5/draftOrder/get        # list drafts
POST /api/distributors-v5/draftOrder/getV2      # paginated list
POST /api/distributors-v5/draftOrder/update
POST /api/distributors-v5/draftOrder/remove
POST /api/distributors-v5/draftOrder/getIds
POST /api/distributors-v5/socketForVoucherNo    # create draft from voucher no
POST /api/distributors-v5/draftOrder/../draft/createOrder   # draft -> live order
```

## Auth notes

- `authkey` / `authKey` header works ONLY on `/v3/shared/integration/*`
  (which has just 3 routes: `ordersByBillNo`, `products`, `outstanding` — all read-only).
- The panel routes need `Authorization: Bearer <token>`.
- Token is an AES/OpenSSL `Salted__` blob (not a JWT), minted server-side.
  The passphrase is NOT in any client bundle — do not try to decrypt it.
- Token has a session lifetime; refresh it from the panel when you get 401.

## Read endpoint (for reference)

```
POST https://fastwhistle.com/v3/shared/integration/ordersByBillNo
Content-Type: application/json
authkey: <integration key>

{ "billNo": ["SLT006815", "SLT006823"], "dateRange": { "start": "2026-03-02", "end": "2026-03-05" } }
```

`dateRange` is ignored by the server. `billNo` accepts a string or array.
