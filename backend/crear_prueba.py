eicar = r'X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
open("prueba_eicar.pdf", "wb").write(b"%PDF-1.4\n" + eicar.encode() + b"\n%%EOF\n")