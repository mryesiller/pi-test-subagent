---
name: reference-vectors
description: Known-correct vectors for Base64, hex, hashes, URL encoding, and epoch timestamps. Use as independent expected values when the function implements that algorithm.
---
# Reference vectors

Base64 (RFC 4648): "" -> "" · f -> Zg== · fo -> Zm8= · foo -> Zm9v · foobar -> Zm9vYmFy
Hex of "foobar": 666f6f626172 · UTF-8 "é" = c3 a9 · "🚀" = f0 9f 9a 80
SHA-256("abc") = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
SHA-256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
URL encodeURIComponent("a b") = "a%20b"
Epoch 0 = 1970-01-01T00:00:00.000Z

Use a vector only when the function really implements that algorithm. Otherwise compute by hand and show the arithmetic in a comment, or assert a property (round-trip, length, charset).
