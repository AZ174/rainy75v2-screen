/* The last 4976 bytes of the standard 0.02 application partition. */
ENTRY(capacity_dispatch)
PHDRS { code PT_LOAD FLAGS(5); }
MEMORY { CODE(rx) : ORIGIN = 0x0807ec90, LENGTH = 0x1370 }
SECTIONS {
 .text : { *(.text*) *(.rodata*) } > CODE :code
 /DISCARD/ : { *(.ARM.exidx*) *(.ARM.extab*) }
 .state : { *(.data*) *(.bss*) *(COMMON) } > CODE :code
}
ASSERT(SIZEOF(.state)==0,"Capacity probe must be stateless")
