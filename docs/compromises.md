File explaining why some features are not complete / done :
- Direct access to catalog from cart : can be replaced by an asynchronous kafka event but makes the prototype buffier and asks for a copy of the database. (look at price event worker example)
- User root for dockerfile : could have been user Node but asks for more permissions setup and less debug capability.