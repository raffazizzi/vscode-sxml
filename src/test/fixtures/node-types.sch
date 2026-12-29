<?xml version="1.0" encoding="UTF-8"?>
<schema xmlns="http://purl.oclc.org/dsdl/schematron" queryBinding="xslt2">
  <pattern><rule context="text()"><assert test="false()">text</assert></rule></pattern>
  <pattern><rule context="comment()"><assert test="false()">comment</assert></rule></pattern>
  <pattern><rule context="processing-instruction('pi')"><assert test="false()">instruction</assert></rule></pattern>
  <pattern><rule context="@n"><assert test="false()">attribute</assert></rule></pattern>
</schema>
