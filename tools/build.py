"""Shared binary and ELF helpers for the Rainy75 V2 builders. SPDX-License-Identifier: MIT."""
import hashlib
import struct
from pathlib import Path

IPS_SHA='32defab7902e57eb972a577fc6cbf3a7e57bc772d59b99f11038370412b77f41'
def require(ok,message):
 if not ok:raise ValueError(message)
def digest(data):return hashlib.sha256(data).hexdigest()
def checked(path,expected):
 data=Path(path).read_bytes();require(digest(data)==expected,'Input SHA-256 does not match the supported revision');return data
def elf(own):
 require(own[:4]==b'\x7fELF' and own[4:6]==bytes([1,1]),'Expected little-endian ELF32')
 h=struct.unpack_from('<16sHHIIIIIHHHHHH',own);sections=[struct.unpack_from('<10I',own,h[6]+i*h[11]) for i in range(h[12])]
 strings=sections[h[13]];names=own[strings[4]:strings[4]+strings[5]]
 name=lambda s:names[s[0]:names.find(b'\0',s[0])].decode();symbols={}
 for s in sections:
  if s[1]!=2:continue
  st=sections[s[6]];ss=own[st[4]:st[4]+st[5]]
  for i in range(s[4],s[4]+s[5],s[9]):
   n,v,size,info,other,idx=struct.unpack_from('<IIIBBH',own,i)
   if n:symbols[ss[n:ss.find(b'\0',n)].decode()]=v
 segments=[struct.unpack_from('<8I',own,h[5]+i*h[9]) for i in range(h[10])]
 return h,sections,name,symbols,segments
def thumb_bl(source,target):
 diff=(target&~1)-source-4;require(diff%2==0 and -(1<<24)<=diff<(1<<24),'BL out of range')
 v=diff&0x1ffffff;s=(v>>24)&1;i1=(v>>23)&1;i2=(v>>22)&1
 return struct.pack('<HH',0xf000|s<<10|(v>>12)&1023,0xd000|((~(i1^s))&1)<<13|((~(i2^s))&1)<<11|(v>>1)&2047)
def far_call(source,target):
 d=target-source;hi=(d+0x800)>>12;lo=d-hi*4096;require(-2048<=lo<=2047,'Invalid far call')
 return struct.pack('<II',((hi&0xfffff)<<12)|(1<<7)|0x17,((lo&0xfff)<<20)|(1<<15)|(1<<7)|0x67)
