# A certificate for the servers of the tests, in DIR of the assets: cert.py DIR HOST...
import datetime as dt, struct, sys
from cryptography import x509
from cryptography.x509.oid import NameOID
from cryptography.hazmat.primitives import hashes, serialization as ser
from cryptography.hazmat.primitives.asymmetric import ec
D = sys.argv[1]; now = dt.datetime.now(dt.timezone.utc)
key = ec.generate_private_key(ec.SECP256R1()); name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "dc test")])
cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(5)
        .not_valid_before(now - dt.timedelta(1)).not_valid_after(now + dt.timedelta(90))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(h) for h in sys.argv[2:]]), False).sign(key, hashes.SHA256()))
n = name.public_bytes(); k = key.public_key().public_bytes(ser.Encoding.DER, ser.PublicFormat.SubjectPublicKeyInfo)
open(D + "/roots.bin", "wb").write(struct.pack(">H", len(n)) + n + struct.pack(">H", len(k)) + k)
open(D + "/../../data/key.pem", "wb").write(key.private_bytes(ser.Encoding.PEM, ser.PrivateFormat.PKCS8, ser.NoEncryption()))
open(D + "/../../data/cert.pem", "wb").write(cert.public_bytes(ser.Encoding.PEM))
